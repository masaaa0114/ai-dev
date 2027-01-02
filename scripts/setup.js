#!/usr/bin/env node
// 初めて使うときの準備（7-3）。
//
//   node setup.js detect                     前提を確かめ、config.json の案を JSON で表示する（ファイルは作らない）
//   node setup.js apply [--set key=value]... 準備をする。--set で案の値を上書きする（例: --set test_command="npm test"）
//   node setup.js sync-templates [--overwrite]  プラグインの新しいテンプレートを準備済みのプロジェクトに届ける（既定では内容が違うものは一覧に出すだけ）
//
// コミットはしない。/dev が中身を人に見せてからコミットする。
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const questions = require("./lib/questions");

const PLUGIN_TEMPLATES = path.join(__dirname, "..", "templates");
const GITIGNORE_LINES = [".ai-dev/state.json", ".ai-dev/hook-errors.log", "PATH.md", ".claude/worktrees/"];
const DENY_RULES = [
  "Bash(git push *)",
  "PowerShell(git push *)",
  "Edit(./.ai-dev/state.json)",
  "Edit(./.ai-dev/templates/**)",
  "Edit(./.ai-dev/config.json)",
];

// フックだけでは守りきれないもの。準備のあとに人に伝える。
const HUMAN_NOTES = [
  "リモートの main は、GitHub の Branch Protection（PR とレビューを必須にする・force push を禁止する）でも守ってください。フックは手元の AI の操作しか止められません。",
  "外部の道具（MCP）の push・マージ・ファイルの書きかえはフックが止めます。使ってよい道具は、人が .ai-dev/config.json の fences.allowed_mcp に名前を足してください。",
  ".ai-dev/config.json（test_command など）は、準備のあとは人だけが直せます（AI は変えられません）。",
];

// コマンドを実行し、成功したか・出力・コマンドが見つからなかったかを返す。
function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", shell: false });
  return { ok: r.status === 0, out: ((r.stdout || "") + (r.stderr || "")).trim(), missing: !!r.error };
}

// git・node・gh の前提を確かめ、package.json や pyproject.toml から config.json の案（テスト・lint・カバレッジのコマンドなど）と、その理由を作る。
function detect(root) {
  const checks = {
    git_repo: run("git", ["rev-parse", "--is-inside-work-tree"], root).ok,
    node: process.version,
    gh_auth: (() => {
      const r = run("gh", ["auth", "status"], root);
      return r.missing ? "gh がインストールされていません" : r.ok ? "ログイン済み" : "未ログイン（人が gh auth login を1回だけ行ってください）";
    })(),
  };
  const config = {
    merge_by: "human",
    max_parallel: 3,
    test_command: "",
    // red で、書いたテストのファイルだけを動かす命令（{files} に入る）。空なら全部のテストを動かす。
    test_file_command: "",
    lint_command: "",
    coverage_min: 80,
    coverage_command: "",
    // coverage_command が test_command と同じテストを全部動かし、テストの失敗で失敗するなら true（レビューで二重に動かさない）。
    coverage_runs_tests: false,
    // AI が質問するときに見るファイル（人が自由に編集できる）の場所。
    question_context: questions.DEFAULT_PATH,
    // このアプリで高リスクとする場所（パスの一部。例: "src/billing/"）。決まった場所（認証・お金・DB の形など）は lib/risk.js が見る。
    risk: { high_paths: [] },
    profiles: {
      stable: { label: "安定型", model: "sonnet", style: "答えのあるものを、正確さと再現性を重視して作る。推測で埋めず、根拠のある案を1つ出す。迷う点は人への質問に書く。" },
      exploratory: { label: "探索型", model: "opus", style: "答えのないものを、複数の案を出して比べる。案ごとに利点・欠点・没案の理由を示し、推奨を1つ添える。決めるのは人。" },
    },
    phase_profiles: { requirements: "stable", spec: "stable", plan: "exploratory", tasks: "stable", implement: "stable", review: "stable", ui: "exploratory" },
    branch_rules: { feature: "feature/{NNN}-{slug}", task: "task/{NNN}-T-{xx}" },
  };
  const reasons = {};
  const pyproject = path.join(root, "pyproject.toml");
  const pkg = path.join(root, "package.json");
  if (fs.existsSync(pyproject)) {
    const t = fs.readFileSync(pyproject, "utf8");
    if (/pytest/.test(t)) {
      // pytest-xdist があれば、テストを同時に動かす（red の1ファイルだけのときは、始める手間のほうが大きいので使わない）。
      const multi = /pytest-xdist/.test(t);
      config.test_command = `python -m pytest${multi ? " -n auto" : ""}`;
      reasons.test_command = multi ? "pyproject.toml に pytest と pytest-xdist がある（テストを同時に動かす）" : "pyproject.toml に pytest がある。pytest-xdist を足して -n auto を付けると、テストを同時に動かせる";
      config.test_file_command = "python -m pytest {files}";
      reasons.test_file_command = "red で、書いたテストだけを動かす（pytest）";
    }
    if (/pytest-cov/.test(t)) {
      config.coverage_command = `${config.test_command || "python -m pytest"} --cov`;
      config.coverage_runs_tests = true;
      reasons.coverage_runs_tests = "カバレッジの計測が、テスト全体の確認を兼ねる";
      reasons.coverage_command = "pyproject.toml に pytest-cov がある";
    }
    if (/ruff/.test(t)) {
      config.lint_command = "python -m ruff check .";
      reasons.lint_command = "pyproject.toml に ruff がある";
    }
  }
  if (fs.existsSync(pkg)) {
    const s = (JSON.parse(fs.readFileSync(pkg, "utf8")).scripts || {});
    if (s.test && !config.test_command) {
      config.test_command = "npm test";
      reasons.test_command = "package.json に test スクリプトがある";
    }
    const deps = { ...(JSON.parse(fs.readFileSync(pkg, "utf8")).devDependencies || {}) };
    if (!config.coverage_command && s.coverage) {
      config.coverage_command = "npm run coverage";
      reasons.coverage_command = "package.json に coverage スクリプトがある";
    } else if (!config.coverage_command && deps.c8 && s.test) {
      if (config.test_command === "npm test") {
        config.coverage_runs_tests = true;
        reasons.coverage_runs_tests = "カバレッジの計測が、テスト全体の確認を兼ねる";
      }
      config.coverage_command = "npx c8 npm test";
      reasons.coverage_command = "package.json に c8 がある";
    }
    if (s.lint && !config.lint_command) {
      config.lint_command = "npm run lint";
      reasons.lint_command = "package.json に lint スクリプトがある";
    }
  }
  if (!config.test_command) reasons.test_command = "見つからなかった（人に聞く）";
  if (!config.test_file_command) reasons.test_file_command = "空のままなら、red でも全部のテストを動かす（例: node --test {files}）";
  if (!config.lint_command) reasons.lint_command = "見つからなかった（人に聞く）";
  reasons.max_parallel = "変えるファイルが重ならないタスクを、同時に進める数の上限。1 にすると、いつも1つずつ進める";
  reasons.question_context = "AI が質問するときに見るファイル。中身は自由に編集でき、別のファイルのパスにも変えられる";
  reasons.coverage_min = "標準の値 [推定]";
  reasons.profiles = "標準の値（安定型=sonnet、探索型=opus）";
  reasons.phase_profiles = "標準の値（plan と ui が探索型、ほかは安定型）";
  if (!config.coverage_command) reasons.coverage_command = "見つからなかった（空のままだとカバレッジは未計測の警告になる。人に聞く）";
  return { checks, config, reasons };
}

// --set key=value の並びを { key: value } にする。値が JSON として読めれば、JSON の値にする。
function parseSets(args) {
  const out = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] !== "--set") continue;
    const kv = args[++i] || "";
    const eq = kv.indexOf("=");
    if (eq < 0) throw new Error(`--set は key=value の形で指定してください: ${kv}`);
    const key = kv.slice(0, eq);
    const raw = kv.slice(eq + 1);
    let value = raw;
    try {
      value = JSON.parse(raw);
    } catch {
      // 文字列のまま使う
    }
    out[key] = value;
  }
  return out;
}

// ファイルにまだない行だけを、最後に追記する（.gitignore 用）。追記した行を返す。
function appendLines(file, lines) {
  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const have = new Set(text.split(/\r?\n/).map((l) => l.trim()));
  const add = lines.filter((l) => !have.has(l));
  if (add.length === 0) return [];
  const sep = text && !text.endsWith("\n") ? "\n" : "";
  fs.writeFileSync(file, text + sep + (text ? "\n# ai-dev\n" : "# ai-dev\n") + add.join("\n") + "\n");
  return add;
}

// .claude/settings.json の permissions.deny に、ai-dev の禁止ルールのうちまだないものを足す。足したルールを返す。
function mergeDeny(file) {
  const settings = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  settings.permissions = settings.permissions || {};
  const deny = settings.permissions.deny || [];
  const add = DENY_RULES.filter((r) => !deny.includes(r));
  settings.permissions.deny = [...deny, ...add];
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(settings, null, 2) + "\n");
  return add;
}

// ファイルがないときだけ作る。作ったら true。
function writeIfMissing(file, text) {
  if (fs.existsSync(file)) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return true;
}

// 準備をする: config.json・テンプレート・.gitignore・.gitattributes・settings.json の deny・constitution.md・非機能要件・決定事項・state.json を作り、やったことの一覧を返す。
function apply(root, sets) {
  const aiDev = path.join(root, ".ai-dev");
  const configFile = path.join(aiDev, "config.json");
  if (fs.existsSync(configFile)) throw new Error(".ai-dev/config.json はすでにあります（準備済み）。");
  const { config } = detect(root);
  // テストのコマンドを人が変えたら、案のコマンドに合わせた設定は使わない（一緒に指定されたものは使う）。
  if ("test_command" in sets && sets.test_command !== config.test_command) Object.assign(config, { test_file_command: "", coverage_runs_tests: false });
  if ("coverage_command" in sets && sets.coverage_command !== config.coverage_command) config.coverage_runs_tests = false;
  Object.assign(config, sets);
  const done = [];
  fs.mkdirSync(aiDev, { recursive: true });
  fs.writeFileSync(configFile, JSON.stringify(config, null, 2) + "\n");
  done.push(".ai-dev/config.json を作りました");

  const tplDir = path.join(aiDev, "templates");
  fs.mkdirSync(tplDir, { recursive: true });
  for (const f of fs.readdirSync(PLUGIN_TEMPLATES)) {
    if (writeIfMissing(path.join(tplDir, f), fs.readFileSync(path.join(PLUGIN_TEMPLATES, f), "utf8"))) done.push(`テンプレート .ai-dev/templates/${f} をコピーしました`);
  }
  const ign = appendLines(path.join(root, ".gitignore"), GITIGNORE_LINES);
  if (ign.length) done.push(`.gitignore に追記しました: ${ign.join(", ")}`);
  if (writeIfMissing(path.join(root, ".gitattributes"), "* text=auto eol=lf\n")) done.push(".gitattributes を作りました（改行を LF にそろえます）");
  const deny = mergeDeny(path.join(root, ".claude", "settings.json"));
  if (deny.length) done.push(`.claude/settings.json の deny に追記しました: ${deny.join(", ")}`);
  if (writeIfMissing(path.join(root, "specs", "constitution.md"), "# constitution\n\nこのプロジェクトで決まったルールだけを書きます。\n")) done.push("specs/constitution.md を作りました");
  const nfr = path.join(PLUGIN_TEMPLATES, "..", "docs", "templates", "non-functional.md");
  if (writeIfMissing(path.join(root, "docs", "non-functional.md"), fs.readFileSync(nfr, "utf8"))) done.push("docs/non-functional.md を作りました（非機能要件。最初にアプリ種別を選んでください）");
  if (writeIfMissing(path.join(root, "docs", "decisions.md"), "# 決定事項（機能をまたぐもの）\n\n| 日付 | 決定 | 理由 | 没案 | 決定者 |\n| --- | --- | --- | --- | --- |\n")) done.push("docs/decisions.md を作りました");

  const placed = placeQuestions(root);
  if (placed) done.push(`質問集 ${placed} を作りました（AI が質問するときに見ます。自由に編集できます）`);

  const common = require("./lib/common");
  common.saveState(root, common.emptyState());
  done.push(".ai-dev/state.json と PATH.md を作りました（どちらも git では管理しません）");
  for (const n of HUMAN_NOTES) done.push(`人へのお願い: ${n}`);
  return done;
}

// 設定（question_context）のパスに質問集がなければ、ひな形を置く。人が編集したものは上書きしない。置いたら、そのパスを返す。
function placeQuestions(root) {
  const file = questions.projectPath(root);
  return writeIfMissing(file, fs.readFileSync(questions.PLUGIN_FILE, "utf8")) ? file : null;
}

// プラグインの templates/ の新しいものを、準備済みのプロジェクトの .ai-dev/templates/ に届ける。
// 内容が違うものは、既定では一覧に出すだけ。overwrite のときだけ上書きする。
function syncTemplates(root, overwrite) {
  const tplDir = path.join(root, ".ai-dev", "templates");
  if (!fs.existsSync(path.join(root, ".ai-dev", "config.json"))) throw new Error("このプロジェクトはまだ準備していません（.ai-dev/config.json がありません）。setup.js apply で準備してください。");
  fs.mkdirSync(tplDir, { recursive: true });
  const res = { copied: [], differs: [], overwritten: [], same: [] };
  for (const f of fs.readdirSync(PLUGIN_TEMPLATES)) {
    const src = fs.readFileSync(path.join(PLUGIN_TEMPLATES, f), "utf8");
    const dest = path.join(tplDir, f);
    if (!fs.existsSync(dest)) {
      fs.writeFileSync(dest, src);
      res.copied.push(f);
    } else if (fs.readFileSync(dest, "utf8") === src) res.same.push(f);
    else if (overwrite) {
      fs.writeFileSync(dest, src);
      res.overwritten.push(f);
    } else res.differs.push(f);
  }
  res.questions = placeQuestions(root);
  return res;
}

const SYNC_NOTE = "注意: 進行中の機能の成果物は、作ったときのテンプレートで LOCK の範囲を検査されます。上書きすると、その機能の成果物が LOCK の検査に通らなくなることがあります。進行中の機能がないときに --overwrite を使ってください。";

// 命令（detect・apply・sync-templates）を読み、それぞれの処理を呼ぶ。
function main() {
  const [cmd, ...args] = process.argv.slice(2);
  const root = path.resolve(process.env.CLAUDE_PROJECT_DIR || process.cwd());
  try {
    if (cmd === "detect") console.log(JSON.stringify(detect(root), null, 2));
    else if (cmd === "sync-templates") {
      const r = syncTemplates(root, args.includes("--overwrite"));
      const lines = [];
      if (r.copied.length) lines.push(`コピーしました: ${r.copied.join(", ")}`);
      if (r.overwritten.length) lines.push(`上書きしました: ${r.overwritten.join(", ")}`);
      if (r.differs.length) lines.push(`内容が違います（上書きしていません。上書きするなら --overwrite）: ${r.differs.join(", ")}`);
      if (r.questions) lines.push(`質問集 ${r.questions} を置きました。自由に編集できます。場所は .ai-dev/config.json の question_context で変えられます（行がなければ人が足します）。`);
      if (!r.copied.length && !r.overwritten.length && !r.differs.length) lines.push("テンプレートはすべて最新です。");
      lines.push(SYNC_NOTE);
      console.log(lines.map((l) => `[ai-dev] ${l}`).join("\n"));
    } else if (cmd === "apply") console.log(apply(root, parseSets(args)).map((l) => `[ai-dev] ${l}`).join("\n"));
    else throw new Error("使い方: setup.js detect | apply [--set key=value]... | sync-templates [--overwrite]");
  } catch (err) {
    console.error(`[ai-dev] ${err.message}`);
    process.exit(1);
  }
}

if (require.main === module) main();
module.exports = { detect, apply, syncTemplates, DENY_RULES, GITIGNORE_LINES, HUMAN_NOTES };
