// 準備 → 新しい機能 → 要望書 → 承認 → 要件定義 → 差し戻し、の流れと、それを守るフックのテスト。
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const h = require("./helpers");

function newFeature() {
  const root = h.makeProject();
  const r = h.node(root, "state.js", ["new", "login"]);
  assert.equal(r.code, 0, r.err);
  return root;
}

const REQ = "specs/001-login/request.md";
const REQS = "specs/001-login/requirements.md";

test("準備: config・テンプレート・.gitignore・deny・state.json ができる", () => {
  const root = h.makeProject();
  for (const f of [".ai-dev/config.json", ".ai-dev/templates/requirements.md", ".ai-dev/state.json", "PATH.md", "specs/constitution.md", "docs/decisions.md"]) {
    assert.ok(fs.existsSync(path.join(root, f)), f);
  }
  assert.match(h.read(root, ".gitignore"), /\.ai-dev\/state\.json/);
  const deny = JSON.parse(h.read(root, ".claude/settings.json")).permissions.deny;
  assert.ok(deny.includes("Bash(git push *)") && deny.includes("PowerShell(git push *)"));
  assert.equal(h.node(root, "setup.js", ["apply"]).code, 1, "2回目の準備は断る");
});

test("準備: 既存の settings.json の設定は消さずに足す", () => {
  const root = h.makeProject({ setup: false });
  fs.mkdirSync(path.join(root, ".claude"));
  fs.writeFileSync(path.join(root, ".claude/settings.json"), JSON.stringify({ permissions: { allow: ["Bash(ls)"], deny: ["Read(./.env)"] } }));
  h.node(root, "setup.js", ["apply", "--set", "merge_by=ai", "--set", "max_parallel=2"]);
  const s = JSON.parse(h.read(root, ".claude/settings.json"));
  assert.deepEqual(s.permissions.allow, ["Bash(ls)"]);
  assert.ok(s.permissions.deny.includes("Read(./.env)"));
  const config = JSON.parse(h.read(root, ".ai-dev/config.json"));
  assert.equal(config.merge_by, "ai");
  assert.equal(config.max_parallel, 2);
});

test("new: 番号を振り、要望書と機能ブランチを作る", () => {
  const root = newFeature();
  assert.ok(fs.existsSync(path.join(root, REQ)));
  assert.equal(h.git(root, "branch", "--show-current").stdout.trim(), "feature/001-login");
  const s = h.state(root);
  assert.equal(s.current, "001-login");
  assert.equal(s.features["001-login"].phase, "request");
  h.node(root, "state.js", ["new", "logout"]);
  assert.ok(h.state(root).features["002-logout"], "次の番号は 002");
});

test("承認の質問: answers が最初から入っていたら止める（偽造の対策）", () => {
  const root = newFeature();
  const r = h.ask(root, "001", "request", { answers: { x: "承認" } });
  assert.equal(r.denied, true);
  assert.match(r.reason, /answers/);
});

test("承認の質問: サブエージェントからは出せない", () => {
  const root = newFeature();
  const r = h.hook(root, "pre-tool.js", {
    tool_name: "AskUserQuestion",
    agent_id: "a1",
    tool_input: { questions: [{ question: "[approve:001:request] テスト" }] },
  });
  assert.equal(r.denied, true);
});

test("承認の質問: 今の工程でないものは聞けない", () => {
  const root = newFeature();
  assert.equal(h.ask(root, "001", "requirements").denied, true);
  assert.equal(h.ask(root, "001", "request").denied, false);
});

test("承認の質問: 直前に LOCK の範囲が壊れていたら止める（Bash で書き換えた場合）", () => {
  const root = newFeature();
  fs.appendFileSync(path.join(root, REQ), "EDIT の外に書いた行\n");
  const r = h.ask(root, "001", "request");
  assert.equal(r.denied, true);
  assert.match(r.reason, /LOCK/);
});

test("承認: フックが記録し、成果物を凍結して次の工程へ進める", () => {
  const root = newFeature();
  const r = h.answer(root, "001", "request", "承認");
  assert.match(r.context, /承認/);
  const f = h.state(root).features["001-login"];
  assert.deepEqual(f.approved, ["request"]);
  assert.equal(f.phase, "requirements");
  assert.equal(f.status, "not_started");
  const w = h.hook(root, "pre-tool.js", { tool_name: "Write", tool_input: { file_path: path.join(root, REQ), content: "x" } });
  assert.equal(w.denied, true);
  assert.match(w.reason, /凍結/);
  assert.match(h.read(root, "PATH.md"), /001-login/);
});

test("工程の順番: 始めていない工程の成果物は書けない", () => {
  const root = newFeature();
  h.answer(root, "001", "request", "承認");
  const before = h.hook(root, "pre-tool.js", { tool_name: "Write", tool_input: { file_path: path.join(root, REQS), content: "x" } });
  assert.equal(before.denied, true);
  assert.equal(h.node(root, "state.js", ["start"]).code, 0);
  assert.ok(fs.existsSync(path.join(root, REQS)));
});

test("LOCK: EDIT の範囲の中の Edit は通り、見出しの Edit は止まる", () => {
  const root = newFeature();
  h.answer(root, "001", "request", "承認");
  h.node(root, "state.js", ["start"]);
  const file = path.join(root, REQS);
  const ok = h.hook(root, "pre-tool.js", {
    tool_name: "Edit",
    tool_input: { file_path: file, old_string: "<!-- EDIT:in-scope -->\n", new_string: "<!-- EDIT:in-scope -->\n- ログインできる [確定]\n" },
  });
  assert.equal(ok.denied, false, ok.reason);
  const ng = h.hook(root, "pre-tool.js", {
    tool_name: "Edit",
    tool_input: { file_path: file, old_string: "## 6. 機能要件", new_string: "## 6. 要件" },
  });
  assert.equal(ng.denied, true);
  const whole = h.hook(root, "pre-tool.js", { tool_name: "Write", tool_input: { file_path: file, content: "# 全部書き直し\n" } });
  assert.equal(whole.denied, true);
});

test("差し戻し: 1つ前の工程に戻り、凍結が解ける", () => {
  const root = newFeature();
  h.answer(root, "001", "request", "承認");
  h.node(root, "state.js", ["start"]);
  h.answer(root, "001", "requirements", "差し戻し");
  const f = h.state(root).features["001-login"];
  assert.equal(f.phase, "request");
  assert.equal(f.status, "in_progress");
  assert.deepEqual(f.approved, []);
  const w = h.hook(root, "pre-tool.js", {
    tool_name: "Edit",
    tool_input: { file_path: path.join(root, REQ), old_string: "<!-- EDIT:want -->\n", new_string: "<!-- EDIT:want -->\nログインしたい\n" },
  });
  assert.equal(w.denied, false, w.reason);
});

test("一時中断と中断メモ", () => {
  const root = newFeature();
  h.answer(root, "001", "request", "一時中断");
  assert.equal(h.state(root).features["001-login"].status, "paused");
  h.node(root, "state.js", ["note", "--done", "要望を書いた", "--next", "承認", "--open", "対象は誰か"]);
  const out = h.node(root, "state.js", ["show"]).out;
  assert.match(out, /一時中断/);
  assert.match(out, /対象は誰か/);
  assert.match(h.read(root, "PATH.md"), /中断メモ/);
});

test("修正・その他の答えでは状態を変えない", () => {
  const root = newFeature();
  h.answer(root, "001", "request", "修正");
  h.answer(root, "001", "request", "よく分からない");
  const f = h.state(root).features["001-login"];
  assert.equal(f.phase, "request");
  assert.equal(f.status, "in_progress");
  assert.equal(f.history.length, 2);
});

test("state.json・テンプレートの原本・PATH.md は直接さわれない", () => {
  const root = newFeature();
  const edit = (p) => h.hook(root, "pre-tool.js", { tool_name: "Write", tool_input: { file_path: path.join(root, p), content: "{}" } }).denied;
  assert.equal(edit(".ai-dev/state.json"), true);
  assert.equal(edit(".ai-dev/templates/request.md"), true);
  assert.equal(edit("PATH.md"), true);
  assert.equal(edit("src/app.py"), false);
  const bash = (command) => h.hook(root, "pre-tool.js", { tool_name: "Bash", tool_input: { command } }).denied;
  assert.equal(bash("echo '{}' > .ai-dev/state.json"), true);
  assert.equal(bash("cat .ai-dev\\state.json"), true);
});

test("push は止める（書き方を変えても）", () => {
  const root = newFeature();
  const bash = (tool, command) => h.hook(root, "pre-tool.js", { tool_name: tool, tool_input: { command } }).denied;
  assert.equal(bash("Bash", "git push origin main"), true);
  assert.equal(bash("Bash", "git -C . push"), true);
  assert.equal(bash("Bash", 'sh -c "git push"'), true);
  assert.equal(bash("PowerShell", "git push"), true);
  assert.equal(bash("Bash", "git status"), false);
  assert.equal(bash("Bash", "git commit -m 'push の準備'"), false);
});

test("ai-dev を使っていないプロジェクトでは何もしない", () => {
  const root = h.makeProject({ setup: false });
  const r = h.hook(root, "pre-tool.js", { tool_name: "Bash", tool_input: { command: "git push" } });
  assert.equal(r.denied, false);
});
