// ないタスクを待つタスク（TDD-14・J-29）と、機能の番号の上限（U-21）。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const h = require("./helpers");
const p = require("./light-project");

// tasks.md の表の 1 行を作る。
const row = (id, deps) => `| ${id} | やること | 001-AC-01-01 | 001-SPEC-01 | tests/a.test.js | ${deps} |`;

test("TDD-14 ないタスクを待つタスク: status も start も着手できないと答え、ない番号を出す", () => {
  const root = p.lightProject();
  p.doc(root, "tasks.md", {
    tasks: ["| ID | やること | 対象AC | 対象SPEC | テストのファイル | 先に終わらせるタスク |", "| --- | --- | --- | --- | --- | --- |", row("001-T-01", "なし"), row("001-T-02", "001-T-01"), row("001-T-03", "001-T-99"), row("001-T-04", "001-T-01<br>001-T-99")].join("\n"),
  });
  p.at(root, "tasks");
  p.edit(root, (f) => Object.assign(f, { phase: "implement", status: "not_started" }));
  assert.equal(h.node(root, "state.js", ["start"]).code, 0);
  const tdd = (...a) => h.node(root, "tdd.js", a);

  const s = tdd("status");
  assert.equal(s.code, 0, s.err);
  assert.match(s.out, /着手できるタスク: 001-T-01\n/);
  assert.match(s.out, /001-T-02 .*（001-T-01 の完了待ち）/);
  assert.match(s.out, /001-T-03 .*（001-T-99 が tasks\.md にないため着手できません）/);
  assert.match(s.out, /001-T-04 .*001-T-99 が tasks\.md にない.*001-T-01 の完了待ち/);

  // 先のタスクが終わっても、ないタスクを待つものは着手できない。
  p.edit(root, (f) => (f.tdd["001-T-01"] = p.DONE));
  assert.match(tdd("status").out, /着手できるタスク: 001-T-02\n/);
  for (const id of ["001-T-03", "001-T-04"]) {
    const r = tdd("start", id);
    assert.equal(r.code, 1);
    assert.match(r.err, /001-T-99 が tasks\.md にありません/);
    assert.equal(p.feature(root).tdd[id].step, "pending");
  }

  p.edit(root, (f) => (f.tdd["001-T-02"] = p.DONE));
  assert.match(tdd("status").out, /着手できるタスクがありません/);
});

test("U-21 機能の番号: 999 までは作れ、その次は何も作らずに断る", () => {
  const root = h.makeProject();
  fs.mkdirSync(path.join(root, "specs", "998-old"), { recursive: true });
  const last = h.node(root, "state.js", ["new", "last"]);
  assert.equal(last.code, 0, last.err);
  assert.ok(h.state(root).features["999-last"]);

  const before = h.read(root, ".ai-dev/state.json");
  const branches = h.git(root, "branch").stdout;
  for (const args of [["new", "over"], ["new", "over", "--fix-of", "999-last"]]) {
    const r = h.node(root, "state.js", args);
    assert.equal(r.code, 1);
    assert.match(r.err, /上限（999）/);
  }
  assert.equal(h.read(root, ".ai-dev/state.json"), before);
  assert.deepEqual(fs.readdirSync(path.join(root, "specs")).filter((d) => /over/.test(d)), []);
  assert.equal(h.git(root, "branch").stdout, branches);
});
