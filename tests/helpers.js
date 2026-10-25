// テスト用: 一時フォルダに準備済みのプロジェクトを作り、フックやスクリプトを子プロセスで動かす。
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const SCRIPTS = path.join(__dirname, "..", "scripts");

function makeProject({ setup = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-dev-test-"));
  git(root, "init", "-q");
  git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "init");
  if (setup) node(root, "setup.js", ["apply"]);
  return root;
}

function git(cwd, ...args) {
  return spawnSync("git", args, { cwd, encoding: "utf8" });
}

function node(root, script, args = []) {
  const r = spawnSync(process.execPath, [path.join(SCRIPTS, script), ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PROJECT_DIR: root },
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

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
    reason: h && h.permissionDecisionReason,
    context: h && h.additionalContext,
  };
}

function state(root) {
  return JSON.parse(fs.readFileSync(path.join(root, ".ai-dev", "state.json"), "utf8"));
}

function read(root, rel) {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

// 承認の質問に人が答えた、という PostToolUse の入力を作る。
function answer(root, num, phase, label) {
  const question = `[approve:${num}:${phase}] テスト`;
  const ti = { questions: [{ question, header: "承認", options: [], multiSelect: false }], answers: { [question]: label } };
  return hook(root, "post-tool.js", { tool_name: "AskUserQuestion", tool_input: ti, tool_response: ti });
}

function ask(root, num, phase, extra = {}) {
  const question = `[approve:${num}:${phase}] テスト`;
  return hook(root, "pre-tool.js", {
    tool_name: "AskUserQuestion",
    tool_input: { questions: [{ question, header: "承認", options: [], multiSelect: false }], ...extra },
  });
}

module.exports = { makeProject, node, hook, state, read, answer, ask, git };
