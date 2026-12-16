// 説明HTMLの流れ: 人の承認は入口と出口、高リスクだけ途中で承認、3回で停止、再発防止。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const h = require("./helpers");
const risk = require("../scripts/lib/risk");

// state.js を動かす。
const st = (root, ...a) => h.node(root, "state.js", a);
// state.json の 001-login の記録を返す。
const feature = (root) => h.state(root).features["001-login"];

// 機能を作り、要望書を承認して、要件定義の工程を始める。
function toRequirements() {
  const root = h.makeProject();
  st(root, "new", "login");
  h.answer(root, "001", "request", "承認");
  assert.equal(st(root, "start").code, 0);
  return root;
}

test("要件定義は承認なしで進み、spec の承認でまとめて承認される", () => {
  const root = toRequirements();
  assert.equal(st(root, "advance").code, 0, st(root, "show").out);
  assert.equal(feature(root).phase, "spec");
  assert.ok(!feature(root).approved.includes("requirements"));
  assert.equal(st(root, "advance").code, 1, "未着手の工程は進められない");
  st(root, "start");
  assert.equal(st(root, "advance").code, 1, "spec は人の承認が必要");
  const edit = h.hook(root, "pre-tool.js", { tool_name: "Edit", tool_input: { file_path: path.join(root, "specs/001-login/requirements.md"), old_string: "<!-- EDIT:in-scope -->\n", new_string: "<!-- EDIT:in-scope -->\n- x\n" } });
  assert.equal(edit.denied, false, edit.reason);
  h.answer(root, "001", "spec", "承認");
  assert.deepEqual(feature(root).approved, ["request", "requirements", "spec"]);
});

test("設計: 別の AI の確認がないと進めない。確認は別の AI だけが書ける", () => {
  const root = toRequirements();
  st(root, "advance");
  st(root, "start");
  h.answer(root, "001", "spec", "承認");
  st(root, "start");
  assert.match(st(root, "advance").err, /別の AI/);
  const file = path.join(root, "specs/001-login/plan-verdict.md");
  const write = (extra) => h.hook(root, "pre-tool.js", { tool_name: "Write", tool_input: { file_path: file, content: "判定: 合格" }, ...extra });
  assert.equal(write({}).denied, true);
  assert.equal(write({ agent_id: "a", agent_type: "ai-dev:plan-check" }).denied, false);
  fs.writeFileSync(file, "判定: 合格\n");
  assert.match(st(root, "advance").err, /書いた内容ではありません/, "シェルなどで書いた判定は信じない");
  h.writeVerdict(root, "plan-verdict.md", "ai-dev:plan-check", "判定: 合格\n");
  assert.match(st(root, "advance").err, /高リスク/, "変わるファイルが分からなければ高リスク");
  const plan = path.join(root, "specs/001-login/plan.md");
  fs.writeFileSync(plan, fs.readFileSync(plan, "utf8").replace("| ファイル | 何をするか | 対象SPEC |\n| --- | --- | --- |", "| ファイル | 何をするか | 対象SPEC |\n| --- | --- | --- |\n| src/label.js | 文言 | 001-SPEC-01 |"));
  h.writeVerdict(root, "plan-verdict.md", "ai-dev:plan-check", "判定: 合格\n");
  const r = st(root, "advance");
  assert.equal(r.code, 0, r.err);
  assert.equal(feature(root).phase, "tasks");
});

test("リスク: コードの差分から分ける。AI の設定は高リスク。上げられるが下げられない", () => {
  const root = h.makeProject();
  h.git(root, "add", "-A");
  const commit = (m) => h.git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", m);
  commit("setup");
  h.git(root, "branch", "-M", "main");
  h.git(root, "switch", "-qc", "feature/x");
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
    h.git(root, "add", "-A");
    commit(rel);
  };
  put("src/label.js", "const title = 'x';\n");
  assert.equal(risk.assess(root, "001-x", {}, "review").level, "low");
  assert.equal(risk.assess(root, "001-x", { risk_forced: "念のため" }, "review").level, "high");
  put("CLAUDE.md", "rule\n");
  assert.equal(risk.assess(root, "001-x", {}, "review").level, "high");
});

test("3回続けて失敗したら止まり、人が「続ける」を選ぶと再開できる", () => {
  const root = h.projectInImplement();
  h.node(root, "tdd.js", ["start", "001-T-01"]);
  fs.mkdirSync(path.join(root, "tests"), { recursive: true });
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, "tests/a.test.js"), "// 001-AC-01-01 001-AC-01-02 001-AC-01-03\n");
  assert.equal(h.node(root, "tdd.js", ["red"]).code, 0);
  for (let i = 0; i < 3; i++) assert.equal(h.node(root, "tdd.js", ["green"]).code, 1);
  assert.match(h.node(root, "tdd.js", ["green"]).err, /止まって/);
  const edit = () => h.hook(root, "pre-tool.js", { tool_name: "Write", tool_input: { file_path: path.join(root, "src/a.txt"), content: "ok" } }).denied;
  assert.equal(edit(), true);
  const q = "[retry:001] どうしますか";
  h.hook(root, "post-tool.js", { tool_name: "AskUserQuestion", tool_input: { questions: [{ question: q }], answers: { [q]: "続ける" } } });
  assert.equal(edit(), false);
});

test("レビュー: 別の AI の判定がない・不合格・古いときは通れない。判定はレビューする AI だけが書ける", () => {
  const root = h.makeProject();
  const review = require("../scripts/lib/review");
  st(root, "new", "login");
  const git = (...a) => h.git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a);
  const commit = () => { git("add", "-A"); git("commit", "-qm", "c"); };
  commit();
  const why = () => review.approvalBlocker(root, "001-login", { ...feature(root), review_check: { ok: true, head: review.headSha(root) } }, "review");
  assert.match(why(), /レビューがありません/);
  h.aiReview(root, "不合格");
  assert.match(why(), /合格していません/);
  h.aiReview(root);
  assert.equal(why(), null);
  fs.appendFileSync(path.join(root, "specs/001-login/review-verdict.md"), "書き足し\n");
  assert.match(why(), /書いた内容ではありません/);
  h.aiReview(root);
  fs.writeFileSync(path.join(root, "app.js"), "x\n");
  commit();
  assert.match(why(), /コードが変わって/);
  const file = path.join(root, "specs/001-login/review-verdict.md");
  const write = (agent_type) => h.hook(root, "pre-tool.js", { tool_name: "Write", tool_input: { file_path: file, content: "判定: 合格" }, agent_id: agent_type && "a", agent_type }).denied;
  assert.equal(write(undefined), true);
  assert.equal(write("ai-dev:implement"), true);
  assert.equal(write("ai-dev:review"), false);
});
