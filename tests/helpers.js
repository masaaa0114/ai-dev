// テスト用: 一時フォルダに準備済みのプロジェクトを作り、フックやスクリプトを子プロセスで動かす。
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("node:assert/strict");
const { spawnSync } = require("child_process");

const SCRIPTS = path.join(__dirname, "..", "scripts");

// 一時フォルダに git のリポジトリを作り、setup.js apply で準備する（setup: false なら準備しない）。
function makeProject({ setup = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-dev-test-"));
  git(root, "init", "-q");
  git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "init");
  if (setup) node(root, "setup.js", ["apply"]);
  return root;
}

// git を実行する。
function git(cwd, ...args) {
  return spawnSync("git", args, { cwd, encoding: "utf8" });
}

// scripts/ のスクリプトを子プロセスで動かし、終了コード・出力を返す。
function node(root, script, args = []) {
  const r = spawnSync(process.execPath, [path.join(SCRIPTS, script), ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PROJECT_DIR: root },
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

// フック（scripts/hooks/）に入力の JSON を渡して動かし、止めたか・理由・Claude に伝える文章を返す。
function hook(root, name, input) {
  const r = spawnSync(process.execPath, [path.join(SCRIPTS, "hooks", name)], {
    cwd: root,
    encoding: "utf8",
    input: JSON.stringify({ cwd: root, ...input }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: root },
  });
  const out = r.stdout ? JSON.parse(r.stdout) : null;
  const h = out && out.hookSpecificOutput;
  return {
    code: r.status,
    denied: !!(h && h.permissionDecision === "deny"),
    asked: !!(h && h.permissionDecision === "ask"),
    reason: h && h.permissionDecisionReason,
    context: h && h.additionalContext,
  };
}

// state.json を読む。
function state(root) {
  return JSON.parse(fs.readFileSync(path.join(root, ".ai-dev", "state.json"), "utf8"));
}

// プロジェクトのファイルを読む。
function read(root, rel) {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

// 要望書の確認（やりたいこと・背景が書かれ、あいまいな言葉がない）を通る中身。要望書がまだ空のときだけ書く。
const VALID_WANT = "登録済みの利用者が、ログイン画面でメールアドレスとパスワードを入れて「ログイン」を押すと、自分のホーム画面が表示される。\n間違っていたときは、画面に「メールアドレスかパスワードが違います」と表示する。";
const VALID_BACKGROUND = "今はだれでもホーム画面を開けてしまい、他の人のデータが見えてしまうため。";
// 「質問の記録」がまだ空なら、人が「ここまででOK」を選んだ行を書く（質問集の確認を通る形）。
function skipQuestions(file) {
  if (!fs.existsSync(file)) return;
  const text = fs.readFileSync(file, "utf8");
  fs.writeFileSync(file, text.replace(/(<!-- EDIT:questions -->\r?\n.*\r?\n\| --- .*)(\r?\n)(<!-- \/EDIT:questions -->)/, "$1$2| 残り | | スキップ | |$2$3"));
}
// 要望書の「やりたいこと」「背景」が空なら、確認を通る中身を書く。
function fillRequest(root, num) {
  const dir = fs.existsSync(path.join(root, "specs")) && fs.readdirSync(path.join(root, "specs")).find((d) => d.startsWith(num + "-"));
  const file = dir && path.join(root, "specs", dir, "request.md");
  if (!file || !fs.existsSync(file)) return;
  skipQuestions(file);
  const text = fs.readFileSync(file, "utf8");
  if (!/<!-- EDIT:want -->\r?\n<!-- \/EDIT:want -->/.test(text)) return;
  fs.writeFileSync(
    file,
    text
      .replace(/(<!-- EDIT:want -->)(\r?\n)(<!-- \/EDIT:want -->)/, `$1$2${VALID_WANT}$2$3`)
      .replace(/(<!-- EDIT:background -->)(\r?\n)(<!-- \/EDIT:background -->)/, `$1$2${VALID_BACKGROUND}$2$3`),
  );
}

// 承認の質問に人が答えた、という PostToolUse の入力を作る。
function answer(root, num, phase, label) {
  if (phase === "request") fillRequest(root, num);
  const question = `[approve:${num}:${phase}] テスト`;
  const ti = { questions: [{ question, header: "承認", options: [], multiSelect: false }], answers: { [question]: label } };
  return hook(root, "post-tool.js", { tool_name: "AskUserQuestion", tool_input: ti, tool_response: ti });
}

// 承認の質問を出そうとした、という PreToolUse の入力で pre-tool.js を動かす。
function ask(root, num, phase, extra = {}) {
  if (phase === "request") fillRequest(root, num);
  if (phase === "ui") for (const d of fs.readdirSync(path.join(root, "specs"))) if (d.startsWith(num + "-")) skipQuestions(path.join(root, "specs", d, "ui.md"));
  const question = `[approve:${num}:${phase}] テスト`;
  return hook(root, "pre-tool.js", {
    tool_name: "AskUserQuestion",
    tool_input: { questions: [{ question, header: "承認", options: [], multiSelect: false }], ...extra },
  });
}

// 「tests/X.test.js に対応する src/X.txt があればテストが通る」という偽のテストコマンドで、TDD の段階を確かめる。
function projectInImplement(extraRow = "") {
  const root = makeProject();
  fs.mkdirSync(path.join(root, ".ai-dev"), { recursive: true });
  fs.writeFileSync(path.join(root, ".ai-dev", "fake-test.js"), "const fs=require('fs');const t=fs.existsSync('tests')?fs.readdirSync('tests'):[];process.exit(t.every((f)=>fs.existsSync('src/'+f.split('.')[0]+'.txt'))?0:1)\n");
  const cfg = path.join(root, ".ai-dev", "config.json");
  const config = JSON.parse(fs.readFileSync(cfg, "utf8"));
  config.test_command = "node .ai-dev/fake-test.js";
  fs.writeFileSync(cfg, JSON.stringify(config));
  node(root, "state.js", ["new", "login"]);
  for (const p of ["request", "requirements", "spec", "plan", "tasks"]) {
    if (p !== "request") node(root, "state.js", ["start"]);
    if (p === "tasks") {
      const file = path.join(root, "specs/001-login/tasks.md");
      fs.writeFileSync(
        file,
        fs.readFileSync(file, "utf8").replace(
          "| 001-T-01 | | | | | なし |",
          "| 001-T-01 | 表示する | 001-AC-01-01<br>001-AC-01-02<br>001-AC-01-03 | 001-SPEC-01 | tests/a.test.js | なし |\n| 001-T-02 | 後で | | | tests/b.test.js | 001-T-01 |" + extraRow,
        ),
      );
    }
    // 実装計画の承認には、確認役の AI の合格の判定が要る。
    if (p === "plan") writeVerdict(root, "plan-verdict.md", "ai-dev:plan-check", "判定: 合格\n");
    answer(root, "001", p, "承認");
  }
  assert.equal(node(root, "state.js", ["start"]).code, 0);
  return root;
}

// 戻り先の質問（[rewind:NNN]）を出す／に答える。
function rewind(root, num, extra = {}) {
  const question = `[rewind:${num}] 戻り先`;
  return hook(root, "pre-tool.js", {
    tool_name: "AskUserQuestion",
    tool_input: { questions: [{ question, header: "戻り先", options: [], multiSelect: false }], ...extra },
  });
}

// 戻り先の質問に人が答えた、という PostToolUse の入力で post-tool.js を動かす。
function answerRewind(root, num, label) {
  const question = `[rewind:${num}] 戻り先`;
  const ti = { questions: [{ question, header: "戻り先", options: [], multiSelect: false }], answers: { [question]: label } };
  return hook(root, "post-tool.js", { tool_name: "AskUserQuestion", tool_input: ti, tool_response: ti });
}

// レビューする AI が「合格」の判定を書いた、という状態を作る。
function aiReview(root, verdict = "合格") {
  const sha = git(root, "rev-parse", "HEAD").stdout.trim();
  writeVerdict(root, "review-verdict.md", "ai-dev:review", `コミット: ${sha}\n判定: ${verdict}\n`);
}

// 確認役の AI が編集ツールで書いた、という状態（ファイルと PostToolUse の記録）を作る。
function writeVerdict(root, name, agentType, content) {
  const file = path.join(root, "specs/001-login", name);
  if (name === "plan-verdict.md") skipQuestions(path.join(root, "specs/001-login/plan.md"));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  hook(root, "post-tool.js", { tool_name: "Write", tool_input: { file_path: file, content }, agent_id: "a1", agent_type: agentType });
}

module.exports = { fillRequest, skipQuestions, writeVerdict, aiReview, makeProject, node, hook, state, read, answer, ask, git, projectInImplement, rewind, answerRewind };
