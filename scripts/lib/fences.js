// どのプロジェクトでも必ず効く柵（.ai-dev/ がなくても動く）。
// 止める理由を文字列で返す。止めないときは null。
// アプリごとの設定は .ai-dev/config.json の fences に書く（なくても既定の柵は効く）:
//   { "fences": { "real_db": ["data/app.db"], "secret_files": ["config/token.txt"] } }
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

// この柵のプログラム自身の場所（プラグインの本体）。AI はここを書きかえられない。
const PLUGIN_ROOT = path.resolve(__dirname, "..", "..");

// 比較用に、区切りを / にそろえ、Windows では大文字と小文字を区別しない。
function norm(p) {
  const s = path.resolve(p).replace(/\\/g, "/");
  return process.platform === "win32" ? s.toLowerCase() : s;
}

function inside(child, parent) {
  const c = norm(child);
  const p = norm(parent);
  return c === p || c.startsWith(p + "/");
}

// --- 設定 -------------------------------------------------------------

function loadFenceConfig(projectDir) {
  const file = path.join(projectDir, ".ai-dev", "config.json");
  if (!fs.existsSync(file)) return { real_db: [], secret_files: [] };
  // 設定が壊れていたら、例外にして呼び出し側で止める（通さない）。
  const cfg = JSON.parse(fs.readFileSync(file, "utf8"));
  const f = (cfg && cfg.fences) || {};
  return { real_db: list(f.real_db), secret_files: list(f.secret_files) };
}

function list(v) {
  return Array.isArray(v) ? v.filter((x) => typeof x === "string" && x) : [];
}

// --- コマンドの読み取り ---------------------------------------------

// git のあとのオプション（-C 道 / -c 設定 / --xxx）を飛ばして、サブコマンドを見る。
// "git"・git.exe・パスつきの git も拾う。
const GIT = String.raw`(?:^|[\s;&|("'\x60/\\])git(?:\.exe)?["']?\s+(?:(?:-C|-c)\s+(?:"[^"]*"|'[^']*'|\S+)\s+|--[\w-]+(?:=\S+)?\s+)*`;

function gitSub(sub, rest = "", flags = "i") {
  return new RegExp(GIT + sub + String.raw`(?![\w-])` + rest, flags);
}

// コマンドを、ファイル名になりうる言葉に分ける。
function tokens(cmd) {
  return String(cmd)
    .split(/[\s"'\x60=<>|;&(),{}[\]]+/)
    .filter(Boolean);
}

function baseName(token) {
  const parts = token.split(/[\\/]+/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : token;
}

// ファイルを書きかえる・消す・動かす書き方。
const WRITE_VERB = /(>|\brm\b|\bdel\b|\bmv\b|\bcp\b|\bsed\b|\btee\b|\btruncate\b|\bdd\b|Set-Content|Add-Content|Out-File|Remove-Item|Move-Item|Copy-Item|Clear-Content|New-Item|\bcopy\b|\bmove\b|\bren(ame)?\b|writeFile|write_text|open\([^)]*['"][wa+])/i;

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

function isSecretName(name, cfg) {
  if (SECRET_SAMPLE.test(name)) return false;
  if (SECRET_NAMES.some((re) => re.test(name))) return true;
  return cfg.secret_files.some((s) => baseName(s).toLowerCase() === name.toLowerCase());
}

function isSecretPath(abs, cfg, projectDir) {
  if (isSecretName(baseName(abs), cfg)) return true;
  return cfg.secret_files.some((s) => norm(path.resolve(projectDir, s)) === norm(abs));
}

const SECRET_REASON = "秘密のファイル（.env や鍵のファイル）は、読む・書く・表示することができません。中身が必要なときは、人に聞いてください。";

// --- 本物の DB ----------------------------------------------------------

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
  if (home && inside(abs, path.join(home, ".claude")) && /settings(\.local)?\.json$/i.test(abs)) return true;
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

function checkCommand(cmd, projectDir, cfg) {
  const text = stripProse(cmd);
  for (const f of COMMAND_FENCES) if (f.re.test(text)) return f.reason;
  if (mergeIntoMain(text, projectDir)) return "main へのマージは人だけが行います。";

  const toks = tokens(text);
  if (toks.some((t) => isSecretName(baseName(t), cfg))) return SECRET_REASON;
  if (secretWouldBeCommitted(text, projectDir, cfg)) return COMMIT_REASON;

  const dbNames = realDbNames(cfg);
  if (dbNames.length) {
    const touchesDb = toks.some((t) => {
      const b = baseName(t).toLowerCase();
      return dbNames.some((d) => b === d || b === d + "-wal" || b === d + "-shm" || b === d + "-journal");
    });
    if (touchesDb && (/\bsqlite3?\b/i.test(text) || WRITE_VERB.test(text))) return DB_REASON;
  }

  if (WRITE_VERB.test(text)) {
    const hit = toks.some((t) => {
      if (!/[\\/.]/.test(t)) return false;
      return isFenceSetting(path.resolve(projectDir, t), projectDir);
    });
    if (hit) return SETTING_REASON;
  }
  return null;
}

// --- 説明の文章を除く -----------------------------------------------------

// コミットメッセージとコメントは、実行されない文章なので、柵の対象から外す。
// 中でコマンドが動く書き方（$( ) やバッククォート）は、外さない。
function stripProse(cmd) {
  let text = String(cmd || "");
  if (gitSub("(commit|tag|merge|notes|stash)").test(text) || /\bgh(\.exe)?\s+(pr|issue|release)\b/i.test(text)) {
    const flag = String.raw`((?:^|\s)(?:-[a-z]*m|--message|--body|--title|--notes)(?:=|\s*))`;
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

function checkFile(tool, ti, projectDir, cfg) {
  const target = ti.file_path || ti.notebook_path || ti.path;
  if (target && typeof target === "string") {
    const abs = path.resolve(projectDir, target);
    if (isSecretPath(abs, cfg, projectDir)) return SECRET_REASON;
    if (EDIT_TOOLS.includes(tool)) {
      if (isRealDb(abs, cfg, projectDir)) return DB_REASON;
      if (isFenceSetting(abs, projectDir)) return SETTING_REASON;
      if (isFencesSectionChanged(abs, tool, ti, projectDir)) return SETTING_REASON;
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

function newText(ti) {
  if (typeof ti.content === "string") return ti.content;
  if (typeof ti.new_source === "string") return ti.new_source;
  if (typeof ti.new_string === "string") return ti.new_string;
  if (Array.isArray(ti.edits)) return ti.edits.map((e) => e.new_string || "").join("\n");
  return "";
}

// .ai-dev/config.json は書いてよいが、fences の部分だけは変えられない。
function isFencesSectionChanged(abs, tool, ti, projectDir) {
  if (norm(abs) !== norm(path.join(projectDir, ".ai-dev", "config.json"))) return false;
  const before = fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : "{}";
  let after;
  if (tool === "Write") after = ti.content || "";
  else {
    after = before;
    const edits = tool === "Edit" ? [ti] : ti.edits || [];
    for (const e of edits) {
      if (!e.old_string || !after.includes(e.old_string)) return false; // ツール自身が失敗する
      after = e.replace_all ? after.split(e.old_string).join(e.new_string || "") : after.replace(e.old_string, () => e.new_string || "");
    }
  }
  let a;
  let b;
  try {
    // リスクの分け方（risk）も、AI がゆるめられないようにする。
    const pick = (t) => {
      const j = JSON.parse(t);
      return [j.fences, j.risk];
    };
    b = pick(before);
    a = pick(after);
  } catch {
    return true; // 読めない JSON にする変更は、止める側に倒す
  }
  return JSON.stringify(a) !== JSON.stringify(b);
}

// --- 入口 ---------------------------------------------------------------

// フックの入力を見て、止める理由を返す。止めないときは null。
function check(input, projectDir) {
  const cfg = loadFenceConfig(projectDir);
  const tool = input.tool_name;
  const ti = input.tool_input || {};
  if (tool === "Bash" || tool === "PowerShell") return checkCommand(ti.command, projectDir, cfg);
  return checkFile(tool, ti, projectDir, cfg);
}

module.exports = { check, checkCommand, isSecretName, PLUGIN_ROOT };
