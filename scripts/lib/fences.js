// どのプロジェクトでも必ず効く柵（.ai-dev/ がなくても動く）。
// 止める理由を文字列で返す。止めないときは null。
// アプリごとの設定は .ai-dev/config.json の fences に書く（なくても既定の柵は効く）:
//   { "fences": { "real_db": ["data/app.db"], "secret_files": ["config/token.txt"] } }
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const c = require("./common");

// この柵のプログラム自身の場所（プラグインの本体）。AI はここを書きかえられない。
const PLUGIN_ROOT = c.realPath(path.resolve(__dirname, "..", ".."));

// 比較用に、区切りを / にそろえ、Windows では大文字と小文字を区別しない（Git Bash の /c/… も C:/… に直す）。
function norm(p) {
  return c.norm(p);
}

// ファイル名を、実体のパスにする（シンボリックリンクの別名で柵をすり抜けられないように）。
function resolveReal(base, p) {
  return c.realPath(path.resolve(base, c.fromMsys(p)));
}

// child が parent と同じか、その中にあるか。
function inside(child, parent) {
  const c = norm(child);
  const p = norm(parent);
  return c === p || c.startsWith(p + "/");
}

// --- 設定 -------------------------------------------------------------

// .ai-dev/config.json の fences（本物の DB・秘密のファイル・使ってよい MCP）を読む。
function loadFenceConfig(projectDir) {
  const file = path.join(projectDir, ".ai-dev", "config.json");
  if (!fs.existsSync(file)) return { real_db: [], secret_files: [], allowed_mcp: [] };
  // 設定が壊れていたら、例外にして呼び出し側で止める（通さない）。
  const cfg = JSON.parse(fs.readFileSync(file, "utf8"));
  const f = (cfg && cfg.fences) || {};
  return { real_db: list(f.real_db), secret_files: list(f.secret_files), allowed_mcp: list(f.allowed_mcp) };
}

// 文字列の配列だけを取り出す（それ以外は空の配列）。
function list(v) {
  return Array.isArray(v) ? v.filter((x) => typeof x === "string" && x) : [];
}

// --- コマンドの読み取り ---------------------------------------------

// git のあとのオプション（-C 道・-C道 / -c 設定 / --git-dir 道・--work-tree 道 / --xxx）を飛ばして、サブコマンドを見る。
// "git"・git.exe・パスつきの git・引用符でかこんだサブコマンド（git 'push'）も拾う。
const GIT_OPT = String.raw`(?:(?:-C|-c)\s*(?:"[^"]*"|'[^']*'|\S+)\s+|--(?:git-dir|work-tree|namespace|exec-path|super-prefix|config-env|attr-source)(?:=|\s+)(?:"[^"]*"|'[^']*'|\S+)\s+|--[\w-]+(?:=\S+)?\s+|-[pPh]\s+)`;
const GIT = String.raw`(?:^|[\s;&|("'\x60/\\])git(?:\.exe)?["']?\s+${GIT_OPT}*["']?`;

// git のサブコマンド（オプションを挟んだ書き方も含む）に当たる正規表現を作る。
function gitSub(sub, rest = "", flags = "i") {
  return new RegExp(GIT + sub + String.raw`(?![\w-])` + rest, flags);
}

// コマンドを、ファイル名になりうる言葉に分ける。
function tokens(cmd) {
  return String(cmd)
    .split(/[\s"'\x60=<>|;&(),{}[\]]+/)
    .filter(Boolean);
}

// パスの最後の名前（ファイル名）を返す。
function baseName(token) {
  const parts = token.split(/[\\/]+/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : token;
}

// プログラムの中でファイルを書きかえる・消す・動かす書き方（node・python・PowerShell など）。
const FILE_API = /(writeFile|appendFile|copyFile|cpSync|renameSync|\brename\(|unlink|rmSync|rmdir|createWriteStream|truncateSync|symlink|write_text|write_bytes|shutil\.|os\.(remove|rename|replace|unlink|symlink)|open\([^)]*['"][wax+]|File\.(Write|Open|Delete|Copy|Move|Append|Create)|WriteAll(Text|Bytes|Lines)|AppendAll|\.writelines?\()/i;
// ファイルを書きかえる・消す・動かす書き方。
const WRITE_VERB = new RegExp(
  String.raw`(>|\brm\b|\bdel\b|\bmv\b|\bcp\b|\bsed\b|\btee\b|\btruncate\b|\bdd\b|\bln\b|\bmklink\b|\brsync\b|\bxcopy\b|\brobocopy\b|perl\s+-[a-z]*i|Set-Content|Add-Content|Out-File|Remove-Item|Move-Item|Copy-Item|Rename-Item|Clear-Content|New-Item|\bcopy\b|\bmove\b|\bren(ame)?\b|${FILE_API.source})`,
  "i",
);
// 消す書き方（. や * を消すと、成果物も消える）。
const DELETE_VERB = /(\brm\b|\bdel\b|\brmdir\b|\brd\b|Remove-Item|\bgit(?:\.exe)?\s+clean\b)/i;

// 害のない書き方（2>&1・>/dev/null・2>$null・>nul）は、書きかえとみなさない。
// 行き先の語がそこで終わるときだけ外す（bash の >$null"specs/a.md" は、つながって specs/a.md に書くため）。
const REDIRECT_END = String.raw`(?=["'\x60]?(?:[\s;&|()<>{},\]]|$))`;
const HARMLESS_REDIRECT = new RegExp(String.raw`(?:\d*>&\d+|&>\s*/dev/null|\d*>>?\s*(?:/dev/null|nul))${REDIRECT_END}`, "gi");
const NULL_VAR_REDIRECT = new RegExp(String.raw`\d*>>?\s*\$null${REDIRECT_END.replace("\\x60", "")}`, "gi");
// bash では $null はただの変数なので、null に値を入れている書き方があれば、>$null を害のないものとみなさない。
const NULL_VAR_SET = /(?<![\w$/])null(?:\+?=(?!=)|\s+in\b)|\b(?:read|mapfile|readarray|printf\s+-v)\b[^;&|\n]*\snull\b/;
// 害のないリダイレクトを外した文字列を返す。残った > は、書きこみとして扱う。
function dropHarmlessRedirects(text) {
  const t = text.replace(HARMLESS_REDIRECT, " ");
  return NULL_VAR_SET.test(text) ? t : t.replace(NULL_VAR_REDIRECT, " ");
}

// コマンドが、ファイルを書きかえる・消す・動かす書き方を含むか。
function writes(text) {
  return WRITE_VERB.test(dropHarmlessRedirects(text));
}

// コマンドの中で、コードをその場で動かす書き方（node -e・python -c・ヒアドキュメント・パイプでの実行など）。
const INLINE = /(?:^|[\s;&|(])(?:node|nodejs|deno|bun)(?:\.exe)?\s+(?:[^;&|\n]*\s)?(?:-e|--eval|-p|--print)\b|(?:^|[\s;&|(])python[\d.]*(?:\.exe)?\s+(?:-[a-zA-Z]+\s+)*-[a-zA-Z]*c\b|(?:^|[\s;&|(])(?:perl|ruby)(?:\.exe)?\s+(?:-[a-zA-Z]+\s+)*-[a-zA-Z]*e\b|(?:node|python[\d.]*|ruby|perl|sh|bash|pwsh|powershell)(?:\.exe)?\b[^;&|\n]*<<|\|\s*(?:node|python[\d.]*|ruby|perl|sh|bash|pwsh|powershell)(?:\.exe)?\b|-EncodedCommand\b|\s-enc\s/i;

// --- 秘密のファイル ---------------------------------------------------

const SECRET_NAMES = [
  /^\.env(\..+)?$/i, // .env と .env.local など
  /^.+\.(pem|key|p12|pfx|jks|keystore)$/i, // 鍵と証明書
  /^id_(rsa|dsa|ecdsa|ed25519)$/i, // SSH の秘密鍵（.pub は公開鍵なので対象外）
  /^(credentials|secrets?)\.(json|ya?ml|toml|ini)$/i,
  /^\.(netrc|pgpass)$/i,
];
// 見本のファイルは秘密ではない。
const SECRET_SAMPLE = /\.(example|sample|template|dist)$/i;

// ファイル名が秘密のファイル（.env・鍵など、または設定で指定したもの）か。見本のファイルは除く。
function isSecretName(name, cfg) {
  if (SECRET_SAMPLE.test(name)) return false;
  if (SECRET_NAMES.some((re) => re.test(name))) return true;
  return cfg.secret_files.some((s) => baseName(s).toLowerCase() === name.toLowerCase());
}

// パスが秘密のファイルか（名前、または設定で指定したパスで判断する）。
function isSecretPath(abs, cfg, projectDir) {
  if (isSecretName(baseName(abs), cfg)) return true;
  return cfg.secret_files.some((s) => norm(path.resolve(projectDir, s)) === norm(abs));
}

const SECRET_REASON = "秘密のファイル（.env や鍵のファイル）は、読む・書く・表示することができません。中身が必要なときは、人に聞いてください。";

// --- 本物の DB ----------------------------------------------------------

// 設定で指定した本物の DB のファイル名（小文字）の一覧。
function realDbNames(cfg) {
  return cfg.real_db.map((p) => baseName(p).toLowerCase());
}

// 本物の DB とその付属ファイル（-wal・-shm・-journal）。
function isRealDb(abs, cfg, projectDir) {
  const a = norm(abs);
  return cfg.real_db.some((p) => {
    const d = norm(path.resolve(projectDir, p));
    return a === d || a === d + "-wal" || a === d + "-shm" || a === d + "-journal";
  });
}

const DB_REASON = "本物の DB は、直接さわれません。テスト用の DB を使ってください。DB の形を変える・データを消すときは、人に聞いてください。";

// --- 柵の設定そのもの ---------------------------------------------------

// AI が書きかえてはいけない、柵と自動の確認の設定。
function isFenceSetting(abs, projectDir) {
  const rel = path.relative(projectDir, abs).replace(/\\/g, "/");
  const relLow = process.platform === "win32" ? rel.toLowerCase() : rel;
  if (/^\.claude\/settings(\.local)?\.json$/i.test(relLow)) return true;
  if (/^\.git\/hooks\//i.test(relLow)) return true;
  if (/^\.github\/workflows\//i.test(relLow)) return true;
  const home = process.env.USERPROFILE || process.env.HOME;
  if (home && (inside(abs, path.join(home, ".claude")) || inside(abs, c.realPath(path.join(home, ".claude")))) && /settings(\.local)?\.json$/i.test(abs)) return true;
  if (inside(abs, PLUGIN_ROOT)) return true;
  return false;
}

const SETTING_REASON = "柵と自動の確認の設定（.claude/settings.json、git のフック、GitHub の自動の確認、ai-dev プラグイン）は、AI は変えられません。変える必要があるときは、人に聞いてください。";

// --- コマンドの柵 ---------------------------------------------------------

const COMMAND_FENCES = [
  {
    re: gitSub("push"),
    reason: "push は人だけが行います（AI の push は禁止）。",
  },
  {
    re: /(?:^|[\s;&|("'\x60/\\])gh(?:\.exe)?\s+pr\s+merge\b/i,
    reason: "main へのマージは人だけが行います。",
  },
  {
    re: gitSub("(rebase|filter-branch|filter-repo|replace|update-ref)"),
    reason: "履歴の書きかえ（rebase など）は、AI はできません。",
  },
  {
    re: gitSub("commit", String.raw`.*\s--amend\b`),
    reason: "コミットの書き直し（--amend）は、AI はできません。新しいコミットを足してください。",
  },
  {
    re: gitSub("reset", String.raw`.*\s--(hard|soft|keep|merge)\b`),
    reason: "履歴を戻す reset は、AI はできません。戻す必要があるときは、人に聞いてください。",
  },
  {
    re: gitSub("reflog", String.raw`\s+(expire|delete)\b`),
    reason: "履歴の記録（reflog）は消せません。",
  },
  {
    re: gitSub("branch", String.raw`.*\s(-D|-f|--force|--delete\s+--force)\b`, ""), // -d（消してよいものだけ消す）は止めない
    reason: "ブランチを強制で消す・動かすことは、AI はできません。",
  },
  {
    re: /\s--no-verify\b/i,
    reason: "自動の確認を飛ばす（--no-verify）ことはできません。",
  },
  {
    re: gitSub("(commit|merge|am|push)", String.raw`(?:\s+\S+)*?\s-n\b`),
    reason: "自動の確認を飛ばす（-n）ことはできません。",
  },
  {
    re: new RegExp(String.raw`(?:^|\s)(?:-c\s*|--config-env[=\s])["']?alias\.|` + GIT + String.raw`config(?![\w-])[^;&|\n]*\balias\.`, "i"),
    reason: "git の別名（alias）は作れません（止めている命令を、別の名前で動かせてしまうため）。",
  },
  {
    // 管理画面は、人だけが答えられる所。AI が自分で起動したり、答えを記録する部品を直接動かしたりできないようにする。
    re: /\b(?:node|nodejs|bun|deno)(?:\.exe)?\b[^;&|\n]*scripts[\\/]+(?:panel\.js|hooks[\\/]+post-tool\.js|lib[\\/]+(?:decide|panel-server)\b)|scripts\b[\s\S]*\b(?:node|nodejs|bun|deno)(?:\.exe)?["']?\s+["']?(?:\.[\\/]+)?(?:panel\.js|(?:hooks[\\/]+)?post-tool\.js)\b/i,
    reason: "管理画面と、承認を記録する部品は、AI は動かせません（承認は人だけが行うため）。画面を開くときは、人に、自分のターミナルで起動してもらってください。",
  },
  {
    re: /core\.hooksPath|disableAllHooks/i,
    reason: "柵（フック）を切ることはできません。",
  },
  {
    re: /(?:^|[\s;&|("'\x60/\\])claude(?:\.exe)?\s+plugins?\s+(disable|uninstall|remove)\b/i,
    reason: "プラグイン（柵）を外すことはできません。",
  },
];

// fetch・pull の「元:main」の形は、切り替えずに main を動かせる。
// リモートの main を手元の main に取り込むだけ（origin main:main）は止めない。
function refspecIntoMain(cmd) {
  for (const m of cmd.matchAll(new RegExp(GIT + String.raw`(?:fetch|pull)(?![\w-])([^;&|\n]*)`, "gi"))) {
    const args = m[1].split(/\s+/).map((a) => a.replace(/["']/g, "")).filter((a) => a && !a.startsWith("-"));
    for (const a of args.slice(1)) {
      const r = a.match(/^\+?([^:]*):(?:refs\/heads\/|heads\/)?(?:main|master)$/);
      if (r && (args[0] === "." || !/^(refs\/heads\/)?(main|master)$/.test(r[1]))) return true;
    }
  }
  return false;
}

// main を作り直す書き方と、GitHub の API でのマージ。
function otherWaysIntoMain(cmd) {
  if (refspecIntoMain(cmd)) return true;
  if (gitSub("(switch|checkout)", String.raw`[^;&|\n]*\s(-C|-B|--force-create)\s+["']?(main|master)(?![\w./-])`, "").test(cmd)) return true;
  if (gitSub("branch", String.raw`[^;&|\n]*\s(-M|-C)\s[^;&|\n]*\b(main|master)(?![\w./-])`, "").test(cmd)) return true;
  return /\bgh(\.exe)?\s+api\b[^;&|\n]*(pulls\/[^\s/]+\/merge\b|\/merges\b|mergePullRequest)/i.test(cmd);
}

// git merge などは、main（master）の上で行うときだけ止める。
function mergeIntoMain(cmd, projectDir) {
  if (otherWaysIntoMain(cmd)) return true;
  // pull は、main 以外のブランチを指定すると、そのブランチのマージになる。
  const pullsOther = [...cmd.matchAll(new RegExp(GIT + String.raw`pull(?![\w-])([^;&|\n]*)`, "gi"))].some((m) =>
    m[1].split(/\s+/).filter((a) => a && !a.startsWith("-")).slice(1).some((a) => !/^["']?(main|master)["']?$/.test(a)),
  );
  if (!pullsOther && !gitSub("(merge|cherry-pick)").test(cmd)) return false;
  if (gitSub("(checkout|switch)", String.raw`\s+(main|master)\b`).test(cmd)) return true;
  const r = spawnSync("git", ["branch", "--show-current"], { cwd: projectDir, encoding: "utf8", timeout: 5000 });
  // 今のブランチが分からないときは、止める側に倒す。
  if (r.status !== 0) return true;
  return /^(main|master)$/.test(r.stdout.trim());
}

// opts.cwd: コマンドを動かす場所（相対のパスの起点）。opts.inline: 中身がそのまま動くコード（REPL）。
function checkCommand(cmd, projectDir, cfg, opts = {}) {
  const cwd = opts.cwd || projectDir;
  const text = stripProse(cmd);
  // 引用符で語を分けた書き方（g"i"t 'push'）も、引用符を外して見る。
  const unquoted = text.replace(/["']/g, "");
  for (const f of COMMAND_FENCES) if (f.re.test(text) || f.re.test(unquoted)) return f.reason;
  if (mergeIntoMain(text, projectDir) || mergeIntoMain(unquoted, projectDir)) return "main へのマージは人だけが行います。";

  const toks = tokens(text);
  const real = (t) => (t.length > 1024 ? null : resolveReal(cwd, t));
  if (toks.some((t) => isSecretName(baseName(t), cfg))) return SECRET_REASON;
  // 別名（シンボリックリンク）が秘密のファイルを指していても止める。
  if (toks.some((t) => /[\\/.]/.test(t) && real(t) && isSecretName(baseName(real(t)), cfg))) return SECRET_REASON;
  if (secretWouldBeCommitted(text, projectDir, cfg)) return COMMIT_REASON;

  // 本物の DB は、読むことも（cat・sqlite3 .dump など）、書くこともできない（Read と同じ）。
  const dbNames = realDbNames(cfg);
  if (dbNames.length) {
    const touchesDb = toks.some((t) => {
      const b = baseName(t).toLowerCase();
      if (dbNames.some((d) => b === d || b === d + "-wal" || b === d + "-shm" || b === d + "-journal")) return true;
      return /[\\/.]/.test(t) && real(t) && isRealDb(real(t), cfg, projectDir);
    });
    if (touchesDb) return DB_REASON;
  }

  // worktree で動いているときは、本体の設定と成果物も守る。
  const main = c.mainRoot(projectDir);
  if (writes(text)) {
    const hit = toks.some((t) => {
      if (!/[\\/.]/.test(t)) return false;
      const abs = real(t) || path.resolve(cwd, t);
      return isFenceSetting(abs, projectDir) || (main && isFenceSetting(abs, main));
    });
    if (hit) return SETTING_REASON;
  }

  if (fs.existsSync(path.join(projectDir, ".ai-dev"))) {
    const r = aiDevCommandReason(text, toks, projectDir, cwd, opts.inline, main);
    if (r) return r;
  }
  return null;
}

// --- ai-dev の成果物と状態（.ai-dev/ があるプロジェクトだけ） ----------------

const STATE_REASON = "state.json を直接さわらないでください。scripts/state.js を使ってください（承認はフックだけが記録します）。";
const TEMPLATE_REASON = "テンプレートの原本（.ai-dev/templates）は変更できません。";
const CONFIG_REASON =
  ".ai-dev/config.json（test_command・lint_command・coverage_command・coverage_min・fences・risk など）は、setup.js apply で作ったあとは AI は変えられません。変える必要があるときは、人に手で直してもらってください。";
const AI_DEV_REASON = ".ai-dev/ の中（ai-dev の設定と状態）は、AI は書きかえられません。必要なときは人に聞いてください。";
const SPECS_REASON =
  "成果物（specs/）と自動で作るファイル（PATH.md）は、シェルのコマンドでは書きかえられません。成果物は編集ツール（Edit/Write）で書きます（凍結・工程・LOCK の確認が効くように）。自動で作るファイルは scripts（state.js・review.js）が作ります。";
const INLINE_REASON =
  "コマンドの中のコード（node -e・python -c・ヒアドキュメント・REPL など）で、ファイルを書きかえることはできません。ファイルは編集ツール（Edit/Write）で書きます（工程・TDD の段階の確認が効くように）。";

const QUESTIONS_REASON = "質問集（config.json の question_context）は、シェルのコマンドでは書きかえられません。編集ツール（Edit/Write）で書き、人の許可をもらってください。";

// .ai-dev/ の中のどこか（止める理由）。中でなければ null。
function aiDevKind(rel) {
  const r = rel.replace(/\\/g, "/");
  if (!/^\.ai-dev(\/|$)/i.test(r)) return null;
  if (/^\.ai-dev\/state\.json$/i.test(r)) return STATE_REASON;
  if (/^\.ai-dev\/templates(\/|$)/i.test(r)) return TEMPLATE_REASON;
  if (/^\.ai-dev\/config\.json$/i.test(r)) return CONFIG_REASON;
  return AI_DEV_REASON;
}

const WORKTREE_REASON =
  "今は別の作業場所（worktree）で動いているので、本体のフォルダやほかの作業場所のファイルは書けません。自分の作業場所の中のファイルを直してください。本体を直す必要があるときは、報告に書いてください。";

// worktree で動く AI が、自分の作業場所の外（本体と、その下のほかの作業場所）を編集ツールで書こうとしていたら、止める理由を返す。
function outsideWorktreeReason(target, projectDir) {
  const main = c.mainRoot(projectDir);
  if (!main || !target) return null;
  const abs = resolveReal(projectDir, target);
  if (inside(abs, projectDir) || !inside(abs, main)) return null;
  return aiDevKind(path.relative(main, abs)) || WORKTREE_REASON;
}

// 守る場所（specs/・PATH.md・.ai-dev/）に当たる語なら、止める理由を返す。
function protectedReason(t, projectDir, cwd) {
  const raw = c.fromMsys(t).replace(/\\/g, "/");
  // .ai-dev は、どこから書いても（cd .ai-dev のあとの相対パスや、変数つきのパスでも）止める。
  if (/(^|\/)\.ai-dev(\/|$)/i.test(raw)) {
    const m = raw.match(/(?:^|\/)(\.ai-dev(?:\/.*)?)$/i);
    return aiDevKind(m ? m[1] : ".ai-dev") || AI_DEV_REASON;
  }
  const guide = c.norm(c.realPath(require("./questions").projectPath(projectDir)));
  for (const base of [cwd, projectDir]) {
    if (c.norm(resolveReal(base, t)) === guide) return QUESTIONS_REASON;
    const rel = path.relative(projectDir, resolveReal(base, t)).replace(/\\/g, "/");
    if (rel.startsWith("..") || path.isAbsolute(rel)) continue;
    const kind = aiDevKind(rel);
    if (kind) return kind;
    if (/^specs(\/|$)/i.test(rel) || /^PATH\.md$/i.test(rel)) return SPECS_REASON;
  }
  return null;
}

// プロジェクトの本体そのもの（. や *）を消す書き方か。
function deletesWholeProject(toks, projectDir, cwd) {
  return toks.some((t) => {
    if (/^(\*|\.\/\*|\.\\\*|\*\.\*)$/.test(t)) return true;
    if (!/[\\/.]/.test(t) || t.startsWith("-")) return false;
    const rel = path.relative(resolveReal(cwd, t), projectDir).replace(/\\/g, "/");
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  });
}

// コマンドが .ai-dev/・specs/ などの守るファイルを書きかえる・消す、プロジェクトをまるごと消す、その場で動かすコードでファイルを書く、ときに理由を返す。
function aiDevCommandReason(text, toks, projectDir, cwd, inline, main) {
  const w = writes(text);
  // git でファイルを戻す・消す書き方も、書きかえとみなす（古い成果物に戻せないように）。
  const gitTouch = gitSub("(checkout|restore|rm|mv|clean|stash)").test(text);
  if (w || gitTouch) {
    for (const t of toks) {
      const r = protectedReason(t, projectDir, cwd) || (main && protectedReason(t, main, cwd));
      if (r) return r;
    }
  }
  // git clean -x / -X は、git で管理しない state.json まで消す。
  if (gitSub("clean", String.raw`[^;&|\n]*\s-[a-zA-Z]*[xX]`, "").test(text)) return STATE_REASON;
  if (DELETE_VERB.test(text) && (deletesWholeProject(toks, projectDir, cwd) || (main && deletesWholeProject(toks, main, cwd)))) return SPECS_REASON;
  if ((inline || INLINE.test(text)) && FILE_API.test(text)) return INLINE_REASON;
  return null;
}

// --- 説明の文章を除く -----------------------------------------------------

// コミットメッセージとコメントは、実行されない文章なので、柵の対象から外す。
// 中でコマンドが動く書き方（$( ) やバッククォート）は、外さない。
function stripProse(cmd) {
  let text = String(cmd || "");
  const ownScript = /\b(state|tdd|review)\.js["']?\s/i.test(text);
  if (gitSub("(commit|tag|merge|notes|stash)").test(text) || /\bgh(\.exe)?\s+(pr|issue|release)\b/i.test(text) || ownScript) {
    // ai-dev のスクリプトの --reason・--title・--done などは、記録に残す文章（実行されない）。
    const own = ownScript ? "|--reason|--title|--done|--next|--open|--note|--prevent|--waive|--intent|--impact|--tests|--findings" : "";
    const flag = String.raw`((?:^|\s)(?:-[a-z]*m|--message|--body|--title|--notes${own})(?:=|\s*))`;
    // -m "$(cat <<'EOF' … EOF )" の形
    text = text.replace(new RegExp(flag + String.raw`"\$\(cat <<-?\s*(['"])(\w+)\2\r?\n[\s\S]*?\r?\n\s*\3\r?\n\s*\)"`, "g"), '$1""');
    // PowerShell の @' … '@
    text = text.replace(new RegExp(flag + String.raw`@'\r?\n[\s\S]*?\r?\n'@`, "g"), '$1""');
    text = text.replace(new RegExp(flag + String.raw`'[^']*'`, "g"), '$1""');
    text = text.replace(new RegExp(flag + String.raw`"((?:\\.|[^"\\])*)"`, "g"), (all, head, body) => (/\$\(|\x60/.test(body) ? all : head + '""'));
  }
  return stripComments(text);
}

// 引用符の外で、行の頭か空白のあとにある # から行の終わりまでを除く。
function stripComments(text) {
  let out = "";
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\" && quote !== "'") {
      out += ch + (text[i + 1] || "");
      i++;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "#" && (i === 0 || /[\s;]/.test(text[i - 1]))) {
      while (i + 1 < text.length && text[i + 1] !== "\n") i++;
      continue;
    }
    out += ch;
  }
  return out;
}

// --- 秘密のファイルのコミット ---------------------------------------------

const COMMIT_REASON = "秘密のファイル（.env や鍵のファイル）が、コミットに入ろうとしています。.gitignore に足して、コミットの対象から外してください。外し方が分からないときは、人に聞いてください。";

// ファイル名を書かなくても（git add -A や git commit）、秘密のファイルが入るときは止める。
function secretWouldBeCommitted(cmd, projectDir, cfg) {
  const adds = [...cmd.matchAll(new RegExp(GIT + String.raw`add(?![\w-])([^;&|\n]*)`, "gi"))];
  const commits = gitSub("commit").test(cmd);
  if (!adds.length && !commits) return false;
  const broad = adds.some((m) =>
    tokens(m[1]).some((a) => {
      if (/^(-A|-u|--all|--update)$/.test(a)) return true;
      if (a.startsWith("-")) return false;
      const p = path.resolve(projectDir, a);
      return !fs.existsSync(p) || !fs.statSync(p).isFile();
    }),
  );
  const all = gitSub("commit", String.raw`[^;&|\n]*\s(-[a-z]*a[a-z]*|--all)(?![\w-])`, "").test(cmd);
  const r = spawnSync("git", ["status", "--porcelain", "-z", "--untracked-files=all"], { cwd: projectDir, encoding: "utf8", timeout: 10000 });
  // 調べられなかったときは、呼び出し側で止める（通さない）。
  if (r.error) throw r.error;
  if (r.status !== 0) return false; // git のリポジトリでなければ、コミットできない
  const entries = r.stdout.split("\0");
  for (let i = 0; i < entries.length; i++) {
    if (!entries[i]) continue;
    const staged = entries[i][0];
    const work = entries[i][1];
    const file = entries[i].slice(3);
    if (staged === "R" || staged === "C") i++; // 次の要素は元の名前
    if (!isSecretName(baseName(file), cfg)) continue;
    if (commits && "AMRC".includes(staged)) return true;
    if (broad && work !== " " && work !== "D") return true;
    if (all && work === "M") return true;
  }
  return false;
}

// --- ファイルの柵 ---------------------------------------------------------

const SCRIPT_EXT = /\.(sh|bash|zsh|ps1|psm1|bat|cmd)$/i;
const EDIT_TOOLS = ["Edit", "Write", "MultiEdit", "NotebookEdit"];

// ファイルを使うツール（Read・Edit・Write・Grep など）: 秘密のファイル・本物の DB・柵の設定・.ai-dev/ の中・スクリプトに隠した止める操作を止める。
function checkFile(tool, ti, projectDir, cfg) {
  const target = ti.file_path || ti.notebook_path || ti.path;
  if (target && typeof target === "string") {
    // 実体のパスで比べる（別名のリンク経由で .env や specs/ を開けないように）。
    const abs = resolveReal(projectDir, target);
    if (isSecretPath(abs, cfg, projectDir) || isSecretPath(path.resolve(projectDir, c.fromMsys(target)), cfg, projectDir)) return SECRET_REASON;
    if (EDIT_TOOLS.includes(tool)) {
      if (isRealDb(abs, cfg, projectDir)) return DB_REASON;
      if (isFenceSetting(abs, projectDir)) return SETTING_REASON;
      // .ai-dev/ の中（config.json・state.json・テンプレート・置いたスクリプト）は、AI は書けない。
      const kind = fs.existsSync(path.join(projectDir, ".ai-dev")) && aiDevKind(path.relative(projectDir, abs));
      if (kind) return kind;
      // スクリプトの中に止める命令を隠しても止める。
      if (SCRIPT_EXT.test(abs)) {
        const r = checkCommand(newText(ti), projectDir, cfg);
        if (r) return `スクリプトの中に、止める操作が書かれています。${r}`;
      }
    } else if (tool === "Read" && isRealDb(abs, cfg, projectDir)) {
      return DB_REASON;
    }
  }
  if (tool === "Grep" && typeof ti.glob === "string" && ti.glob.split(/[,{}\s]+/).some((g) => globHitsSecret(baseName(g), cfg))) {
    return SECRET_REASON;
  }
  return null;
}

// .env* のような探し方が、秘密のファイルに当たるか。
function globHitsSecret(g, cfg) {
  return [g, g.replace(/[*?]/g, ""), g.replace(/[*?]/g, "x")].some((n) => n && isSecretName(n, cfg));
}

// 編集ツールの入力から、書き込む新しい内容を取り出す。
function newText(ti) {
  if (typeof ti.content === "string") return ti.content;
  if (typeof ti.new_source === "string") return ti.new_source;
  if (typeof ti.new_string === "string") return ti.new_string;
  if (Array.isArray(ti.edits)) return ti.edits.map((e) => e.new_string || "").join("\n");
  return "";
}

// --- 外部の道具（MCP）と REPL -------------------------------------------

// push・マージの道具は、どのプロジェクトでも止める。
const MCP_MERGE = /merge|push/i;
// ai-dev のプロジェクトでは、ファイル・ブランチ・コミットを書きかえる道具も止める（工程と TDD の柵を通らないため）。
const MCP_WRITE = /(write|edit|create|update|delete|remove|move|rename|upload|patch|put|commit|fork|copy)/i;
const MCP_FS = /(file|dir|directory|folder|path|branch|commit|ref|tag|content)/i;
const MCP_REASON =
  "外部の道具（MCP）での push・マージ・ファイルやブランチの書きかえは、止めています。使う必要があるときは、人が .ai-dev/config.json の fences.allowed_mcp に道具の名前を足してください（リモートの main は、GitHub の Branch Protection でも守ってください）。";

const PANEL_REASON = "管理画面は人だけが使います（承認は人だけが行うため）。AI は開けません。";

// MCP の道具が、設定の allowed_mcp で許されているか（* で前方一致）。
function mcpAllowed(tool, cfg) {
  return cfg.allowed_mcp.some((a) => tool === a || (a.endsWith("*") && tool.startsWith(a.slice(0, -1))));
}

// MCP の道具: パスらしい引数が守るファイルを指していないか、push・マージ・ファイルの書きかえの道具でないかを確かめる。
function checkMcp(tool, ti, projectDir, cfg) {
  // ブラウザを動かす道具で、人の管理画面を開かせない（承認のボタンを押せてしまうため）。
  const panel = require("./asks").livePanel(projectDir);
  if (panel && new RegExp(String.raw`(?:127\.0\.0\.1|localhost|\[::1\]):${panel.port}\b`, "i").test(JSON.stringify(ti || {}))) return PANEL_REASON;
  // パスらしい引数が、秘密のファイルや柵の設定を指していないか。
  for (const [k, v] of Object.entries(ti || {})) {
    if (typeof v !== "string" || !/path|file|dir|source|destination|target/i.test(k)) continue;
    const r = checkFile("Write", { file_path: v }, projectDir, cfg);
    if (r) return r;
  }
  if (mcpAllowed(tool, cfg)) return null;
  const name = tool.split("__").slice(2).join("__") || tool;
  if (MCP_MERGE.test(name)) return MCP_REASON;
  if (fs.existsSync(path.join(projectDir, ".ai-dev")) && MCP_WRITE.test(name) && MCP_FS.test(name)) return MCP_REASON;
  return null;
}

// REPL の入力から、動かすコードの文字列を取り出す。
function replText(ti) {
  for (const k of ["code", "command", "source", "script", "input"]) if (typeof (ti || {})[k] === "string") return ti[k];
  return JSON.stringify(ti || {});
}

// --- 入口 ---------------------------------------------------------------

// フックの入力を見て、止める理由を返す。止めないときは null。
function check(input, projectDir) {
  projectDir = c.realPath(projectDir);
  const cfg = loadFenceConfig(projectDir);
  const tool = input.tool_name;
  const ti = input.tool_input || {};
  const cwd = input.cwd ? c.realPath(input.cwd) : projectDir;
  if (tool === "Bash" || tool === "PowerShell") return checkCommand(ti.command, projectDir, cfg, { cwd });
  // REPL（Code Mode）の中身は、その場で動くコードとして、コマンドと同じ柵を通す。
  if (tool === "REPL") return checkCommand(replText(ti), projectDir, cfg, { cwd, inline: true });
  if (tool.startsWith("mcp__")) return checkMcp(tool, ti, projectDir, cfg);
  return checkFile(tool, ti, projectDir, cfg);
}

module.exports = { check, checkCommand, dropHarmlessRedirects, outsideWorktreeReason, isSecretName, aiDevKind, PLUGIN_ROOT, STATE_REASON, CONFIG_REASON };
