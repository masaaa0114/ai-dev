// 名称の統一: 改名前のファイル・キー・列名・命令を持つ既存のプロジェクトが、そのまま続けられることのテスト。
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const h = require("./helpers");
const c = require("../scripts/lib/common");
const { listAcs, listFindings, listVisualChecks } = require("../scripts/lib/review");
const { resolve } = require("../scripts/lib/profile");

const ID = "001-login";
// ファイルを書く（フォルダがなければ作る）。
const write = (root, rel, text) => {
  const f = path.join(root, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};
// EDIT の範囲に1行だけの表を作る。
const table = (name, header, row) => `<!-- EDIT:${name} -->\n| ${header} |\n| --- |\n| ${row} |\n<!-- /EDIT:${name} -->\n`;
// state.json の 001-login の記録を、テストの都合で書きかえる。
const patch = (root, fn) => {
  const s = h.state(root);
  fn(s.features[ID], s);
  write(root, ".ai-dev/state.json", JSON.stringify(s));
};
// UI設計の途中で、プラグインが改名された状態を作る。
function legacyUi() {
  const root = h.makeProject();
  h.node(root, "state.js", ["new", "login"]);
  h.answer(root, "001", "request", "承認");
  h.node(root, "state.js", ["start"]);
  h.answer(root, "001", "requirements", "承認");
  const tpl = h.read(root, ".ai-dev/templates/ui.md").replace("# ui：", "# design：");
  write(root, ".ai-dev/templates/design.md", tpl);
  write(root, `specs/${ID}/design.md`, tpl.replace(/\{\{NNN\}\}/g, "001").replace(/\{\{feature\}\}/g, ID));
  patch(root, (f) => {
    f.design = { status: "in_progress", started_at: "t", approved_at: null };
  });
  return root;
}
// ツールと入力を pre-tool.js に通す。
const pre = (root, tool_name, tool_input, extra = {}) => h.hook(root, "pre-tool.js", { tool_name, tool_input, ...extra });

test("改名前の state.json の design は ui として読み、ゲートが効き続ける", () => {
  const root = legacyUi();
  assert.equal(c.loadState(root).features[ID].ui.status, "in_progress");
  assert.match(h.ask(root, "001", "spec").reason, /UI設計が未承認/);
});

test("改名前の design.md は改名せずにそのまま使い、承認後は凍結する", () => {
  const root = legacyUi();
  const r = h.node(root, "state.js", ["ui", "start"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /design\.md/);
  assert.equal(fs.existsSync(path.join(root, `specs/${ID}/ui.md`)), false, "新しい名前のファイルは作らない");
  h.answer(root, "001", "ui", "承認");
  const f = h.state(root).features[ID];
  assert.equal(f.ui.status, "approved");
  assert.equal(f.design, undefined);
  assert.equal(pre(root, "Write", { file_path: path.join(root, `specs/${ID}/design.md`), content: "x" }).denied, true);
  assert.equal(pre(root, "Write", { file_path: path.join(root, `specs/${ID}/design/mock.html`), content: "x" }).denied, true);
});

test("改名前の列名（対応FR・関係AC/SPEC）と design.md の画面確認の項目を読める", () => {
  const root = h.makeProject();
  write(root, `specs/${ID}/requirements.md`, table("acceptance", "ID | 対応FR", "001-AC-01-01 | 001-REQ-01"));
  write(root, `specs/${ID}/review.md`, table("findings", "ID | 重大度 | 関係AC/SPEC", "001-R-01 | minor | 001-AC-01-01"));
  write(root, `specs/${ID}/design.md`, table("visual-checks", "ID | 対象DSG・UX", "001-VC-01 | 001-DSG-01"));
  assert.equal(listAcs(root, ID)[0].req, "001-REQ-01");
  assert.equal(listFindings(root, ID)[0].ref, "001-AC-01-01");
  assert.equal(listVisualChecks(root, ID)[0].id, "001-VC-01");
});

test("判定ファイル: 新しい名前がなければ古い名前を読む。古い名前も勝手には書けない", () => {
  const root = h.makeProject();
  write(root, `specs/${ID}/ai-review.md`, "判定: 合格\n");
  assert.equal(c.featureFile(root, ID, "review-verdict.md"), "ai-review.md");
  write(root, `specs/${ID}/review-verdict.md`, "判定: 合格\n");
  assert.equal(c.featureFile(root, ID, "review-verdict.md"), "review-verdict.md");
  for (const name of ["ai-review.md", "review-verdict.md", "design-check.md", "plan-verdict.md"]) {
    assert.equal(pre(root, "Write", { file_path: path.join(root, `specs/${ID}/${name}`), content: "判定: 合格" }).denied, true, name);
    assert.equal(pre(root, "Bash", { command: `echo x > specs/${ID}/${name}` }).denied, true, name);
  }
});

test("config.json の phase_profiles.design は ui として読む", () => {
  assert.equal(resolve({ phase_profiles: { design: "stable" } }, "ui").profile, "stable");
  assert.equal(resolve({ phase_profiles: { design: "stable", ui: "exploratory" } }, "ui").profile, "exploratory");
});

test("state.js の ui・verify は、サブエージェントから使えない", () => {
  const root = h.makeProject();
  for (const args of ["ui start", "verify 001-AC-01-01 pass"]) {
    const command = `node "/x/scripts/state.js" ${args}`;
    assert.equal(pre(root, "Bash", { command }, { agent_id: "a1" }).denied, true, args);
    assert.equal(pre(root, "Bash", { command }).denied, false, args);
  }
});

test("改名前の命令は、新しい命令を案内して止まる", () => {
  const root = h.projectInImplement();
  assert.match(h.node(root, "review.js", ["verify", "001-AC-01-01", "pass"]).err, /state\.js verify/);
  assert.match(h.node(root, "state.js", ["design", "start"]).err, /state\.js ui/);
  assert.match(h.node(root, "tdd.js", ["rebase", "--reason", "x"]).err, /reset-base/);
});
