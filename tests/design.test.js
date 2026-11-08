// design の流れ（f.design）：開始・編集・ゲート・承認・差し戻し・テンプレートの同期のテスト。
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const h = require("./helpers");
const { resolve } = require("../scripts/lib/profile");
const { listVisualChecks } = require("../scripts/lib/review");

const DOC = "specs/001-login/design.md";
const MOCK = "specs/001-login/design/mock-A.html";

// 要件定義まで承認した（今の工程が spec）プロジェクト。
function atSpec() {
  const root = h.makeProject();
  h.node(root, "state.js", ["new", "login"]);
  h.answer(root, "001", "request", "承認");
  h.node(root, "state.js", ["start"]);
  h.answer(root, "001", "requirements", "承認");
  assert.equal(h.state(root).features["001-login"].phase, "spec");
  return root;
}
const withDesign = () => {
  const root = atSpec();
  assert.equal(h.node(root, "state.js", ["design", "start"]).code, 0);
  return root;
};
const edit = (root, file, old_string, new_string) =>
  h.hook(root, "pre-tool.js", { tool_name: "Edit", tool_input: { file_path: path.join(root, file), old_string, new_string } });
const writeMock = (root) => h.hook(root, "pre-tool.js", { tool_name: "Write", tool_input: { file_path: path.join(root, MOCK), content: "<html></html>" } });
const designState = (root) => h.state(root).features["001-login"].design;
const patchState = (root, fn) => {
  const p = path.join(root, ".ai-dev", "state.json");
  const s = JSON.parse(fs.readFileSync(p, "utf8"));
  fn(s.features["001-login"]);
  fs.writeFileSync(p, JSON.stringify(s));
};
const VC_PLACEHOLDER = "| 001-VC-01 | | | | スクリーンショット | [推定] |";

test("design start: 要件定義の承認前は失敗、承認後に成功して成果物ができる", () => {
  const root = h.makeProject();
  h.node(root, "state.js", ["new", "login"]);
  assert.equal(h.node(root, "state.js", ["design", "start"]).code, 1, "要件定義の承認前");
  h.answer(root, "001", "request", "承認");
  h.node(root, "state.js", ["start"]);
  h.answer(root, "001", "requirements", "承認");
  fs.rmSync(path.join(root, ".ai-dev/templates/design.md"));
  const r = h.node(root, "state.js", ["design", "start"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(fs.existsSync(path.join(root, DOC)));
  assert.ok(fs.existsSync(path.join(root, "specs/001-login/design")));
  assert.ok(fs.existsSync(path.join(root, ".ai-dev/templates/design.md")), "テンプレートがコピーされる");
  assert.equal(designState(root).status, "in_progress");
  assert.match(h.read(root, "PATH.md"), /design（作業中）/);
});

test("design start: spec より先に進んだあと・承認済みの design には使えない", () => {
  const root = withDesign();
  h.answer(root, "001", "design", "承認");
  assert.equal(h.node(root, "state.js", ["design", "start"]).code, 1, "承認済み");
  patchState(root, (f) => {
    delete f.design;
    f.phase = "plan";
  });
  assert.equal(h.node(root, "state.js", ["design", "start"]).code, 1, "工程が spec でない");
});

test("編集: design start 前は deny、作業中は EDIT の範囲とモックだけ書ける", () => {
  const root = atSpec();
  assert.equal(writeMock(root).denied, true);
  h.node(root, "state.js", ["design", "start"]);
  assert.equal(edit(root, DOC, "<!-- EDIT:purpose -->\n", "<!-- EDIT:purpose -->\n使う場面 [確定]\n").denied, false);
  assert.equal(edit(root, DOC, "## 1. 画面の目的と使う場面", "## 1. 目的").denied, true, "見出しは書き換えられない");
  const mock = writeMock(root);
  assert.equal(mock.denied, false, mock.reason);
});

test("ゲート: design が作業中の間は spec の承認の質問・start が止まり、承認すると通る", () => {
  const root = withDesign();
  const q = h.ask(root, "001", "spec");
  assert.equal(q.denied, true);
  assert.match(q.reason, /design が未承認/);
  assert.equal(h.node(root, "state.js", ["start"]).code, 1);
  h.answer(root, "001", "design", "承認");
  assert.equal(h.node(root, "state.js", ["start"]).code, 0);
  const q2 = h.ask(root, "001", "spec");
  assert.ok(!/design が未承認/.test(q2.reason || ""));
});

test("承認: design の質問は start 前 deny・作業中は通り、答えは f.design だけを変える", () => {
  const root = atSpec();
  assert.equal(h.ask(root, "001", "design").denied, true);
  h.node(root, "state.js", ["design", "start"]);
  const q = h.ask(root, "001", "design");
  assert.equal(q.denied, false, q.reason);
  const before = JSON.parse(JSON.stringify(h.state(root).features["001-login"]));

  h.answer(root, "001", "design", "修正");
  assert.equal(designState(root).status, "in_progress");
  h.answer(root, "001", "design", "差し戻し");
  assert.equal(designState(root).status, "in_progress");
  h.answer(root, "001", "design", "一時中断");
  assert.equal(designState(root).status, "paused");
  assert.equal(h.ask(root, "001", "design").denied, true, "中断中は承認を求められない");
  h.node(root, "state.js", ["design", "start"]);
  assert.equal(designState(root).status, "in_progress", "再開できる");
  const r = h.answer(root, "001", "design", "承認");
  assert.match(r.context, /design を「承認」/);
  const f = h.state(root).features["001-login"];
  assert.equal(f.design.status, "approved");
  assert.ok(f.design.approved_at);
  assert.equal(f.phase, before.phase);
  assert.deepEqual(f.approved, before.approved);
});

test("承認: トレースに error（存在しない DSG を参照する VC）があれば質問が止まる", () => {
  const root = withDesign();
  const file = path.join(root, DOC);
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(VC_PLACEHOLDER, "| 001-VC-01 | 001-DSG-09 | 360px | x | スクリーンショット | [推定] |"));
  const q = h.ask(root, "001", "design");
  assert.equal(q.denied, true);
  assert.match(q.reason, /001-DSG-09/);
});

test("凍結: 承認後は design.md もモックも書けない", () => {
  const root = withDesign();
  h.answer(root, "001", "design", "承認");
  assert.equal(edit(root, DOC, "<!-- EDIT:purpose -->\n", "<!-- EDIT:purpose -->\nx\n").denied, true);
  assert.equal(writeMock(root).denied, true);
});

test("差し戻し: 戻り先に design を選ぶと再オープンし、工程と承認は変わらない", () => {
  const root = withDesign();
  h.answer(root, "001", "design", "承認");
  patchState(root, (f) => {
    f.rewind_pending = true;
  });
  const before = h.state(root).features["001-login"];
  h.answerRewind(root, "001", "design（画面設計）");
  const f = h.state(root).features["001-login"];
  assert.equal(f.design.status, "in_progress");
  assert.equal(f.design.approved_at, null);
  assert.equal(f.phase, before.phase);
  assert.deepEqual(f.approved, before.approved);
  assert.equal(f.rewind_pending, undefined);
});

test("差し戻し: design を使っていない機能では戻り先にできず、rewind_pending が残る", () => {
  const root = atSpec();
  patchState(root, (f) => {
    f.rewind_pending = true;
  });
  const r = h.answerRewind(root, "001", "design");
  assert.match(r.context, /design の流れを使っていない/);
  assert.equal(h.state(root).features["001-login"].rewind_pending, true);
  assert.equal(h.state(root).features["001-login"].design, undefined);
});

test("state.js rewind design: 直前が reject のときだけ通る", () => {
  const root = withDesign();
  h.answer(root, "001", "design", "承認");
  assert.equal(h.node(root, "state.js", ["rewind", "design", "--reason", "x"]).code, 1, "直前が reject でない");
  patchState(root, (f) => {
    f.history.push({ at: "t", phase: "review", decision: "reject", answer: "差し戻し" });
  });
  const r = h.node(root, "state.js", ["rewind", "design", "--reason", "x"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(designState(root).status, "in_progress");
  assert.equal(h.state(root).features["001-login"].phase, "spec");
});

test("state.js: design 命令はサブエージェント（agent_id あり）から使えない", () => {
  const root = atSpec();
  const r = h.hook(root, "pre-tool.js", { tool_name: "Bash", agent_id: "a1", tool_input: { command: 'node "/x/scripts/state.js" design start' } });
  assert.equal(r.denied, true);
});

test("review: listVisualChecks は design.md がなければ空、あれば表の行を返す", () => {
  const root = withDesign();
  assert.deepEqual(listVisualChecks(root, "001-other"), []);
  const file = path.join(root, DOC);
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(VC_PLACEHOLDER, "| 001-VC-01 | 001-DSG-01 | 360px | キーが 48px 以上 | スクリーンショット | [推定] |"));
  assert.deepEqual(listVisualChecks(root, "001-login"), [{ id: "001-VC-01", target: "001-DSG-01", width: "360px", then: "キーが 48px 以上", method: "スクリーンショット" }]);
});

test("profile: design は探索型・opus。phase_profiles に design がない既存の config でも通る", () => {
  const root = h.makeProject();
  const r = JSON.parse(h.node(root, "profile.js", ["show", "design"]).out);
  assert.equal(r.profile, "exploratory");
  assert.equal(r.model, "opus");
  assert.equal(resolve({ phase_profiles: { spec: "stable" } }, "design").profile, "exploratory");
  assert.throws(() => resolve({}, "nothing"), /design/);
});

test("sync-templates: 欠けたものはコピー、差があるものは一覧だけ、--overwrite で上書き", () => {
  const root = h.makeProject();
  const tdir = path.join(root, ".ai-dev/templates");
  fs.rmSync(path.join(tdir, "design.md"));
  fs.writeFileSync(path.join(tdir, "review.md"), "古い\n");
  const r = h.node(root, "setup.js", ["sync-templates"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(fs.existsSync(path.join(tdir, "design.md")));
  assert.equal(fs.readFileSync(path.join(tdir, "review.md"), "utf8"), "古い\n");
  assert.match(r.out, /review\.md/);
  assert.match(r.out, /LOCK/);
  const o = h.node(root, "setup.js", ["sync-templates", "--overwrite"]);
  assert.equal(o.code, 0, o.err);
  assert.notEqual(fs.readFileSync(path.join(tdir, "review.md"), "utf8"), "古い\n");
  assert.equal(h.node(h.makeProject({ setup: false }), "setup.js", ["sync-templates"]).code, 1, "準備前はエラー");
});
