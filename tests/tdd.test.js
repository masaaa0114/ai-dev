// 実装の工程の TDD（tdd.js）のテスト。red → green → refactor の順番、段階ごとに書けるファイル、back・reset-base・--waive の例外、実装の承認と差し戻しを確かめる。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const h = require("./helpers");

const { projectInImplement } = h;

// tdd.js を動かす。
const tdd = (root, ...args) => h.node(root, "tdd.js", args);
// ファイルを書く（フォルダがなければ作る）。
const write = (root, rel, text) => {
  const f = path.join(root, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};
// ファイルを書こうとした、という入力で pre-tool.js を動かす。
const edit = (root, rel) => h.hook(root, "pre-tool.js", { tool_name: "Write", tool_input: { file_path: path.join(root, rel), content: "x" } });
const TEST_BODY = "// 001-AC-01-01 001-AC-01-02 001-AC-01-03 001-SPEC-01\n";

test("TDD: red → green → refactor の順に進み、段階ごとにコミットされる", () => {
  const root = projectInImplement();
  assert.equal(h.state(root).features["001-login"].phase, "implement");
  let r = tdd(root, "start", "001-T-01");
  assert.equal(r.code, 0, r.err);
  write(root, "tests/a.test.js", TEST_BODY);
  r = tdd(root, "red");
  assert.equal(r.code, 0, r.err + r.out);
  assert.match(r.out, /red を確認/);
  write(root, "src/a.txt", "ok");
  r = tdd(root, "green");
  assert.equal(r.code, 0, r.err);
  r = tdd(root, "refactor");
  assert.equal(r.code, 0, r.err);
  assert.equal(h.state(root).features["001-login"].tdd["001-T-01"].step, "done");
  const log = h.git(root, "log", "--format=%s").stdout;
  for (const s of ["red(001-T-01)", "green(001-T-01)", "refactor(001-T-01)"]) assert.ok(log.includes(s), s);
});

test("red: テストを書かずに検証すると止まる／ID がないテストも止まる", () => {
  const root = projectInImplement();
  tdd(root, "start", "001-T-01");
  assert.match(tdd(root, "red").err, /テストが書かれていません/);
  write(root, "tests/a.test.js", "// ID なし\n");
  assert.match(tdd(root, "red").err, /対象の ID が入っていません/);
});

test("red: テストが通ってしまうなら red ではない（先に進めない）", () => {
  const root = projectInImplement();
  write(root, "src/a.txt", "もうある");
  h.git(root, "add", "-A");
  h.git(root, "-c", "user.name=t", "-c", "user.email=t@e.com", "commit", "-q", "-m", "pre");
  tdd(root, "start", "001-T-01");
  write(root, "tests/a.test.js", TEST_BODY);
  const r = tdd(root, "red");
  assert.equal(r.code, 1);
  assert.match(r.err, /最初から通ってしまいました/);
  assert.equal(h.state(root).features["001-login"].tdd["001-T-01"].step, "red");
});

test("red の間に製品コードを書くと、フックにも検証にも止められる", () => {
  const root = projectInImplement();
  tdd(root, "start", "001-T-01");
  assert.equal(edit(root, "src/app.js").denied, true);
  assert.equal(edit(root, "tests/a.test.js").denied, false);
  // フックを通らない書き方（Bash など）でも、検証で止まる
  write(root, "tests/a.test.js", TEST_BODY);
  write(root, "src/app.js", "// こっそり");
  assert.match(tdd(root, "red").err, /製品コードを変えられません/);
});

test("green・refactor の間はテストを書き換えられない（フックと検証の両方）", () => {
  const root = projectInImplement();
  tdd(root, "start", "001-T-01");
  write(root, "tests/a.test.js", TEST_BODY);
  tdd(root, "red");
  assert.equal(edit(root, "tests/a.test.js").denied, true);
  assert.equal(edit(root, "src/app.js").denied, false);
  write(root, "src/a.txt", "ok");
  write(root, "tests/a.test.js", TEST_BODY + "// テストを弱めた\n");
  assert.match(tdd(root, "green").err, /テストが red のときから変わっています/);
});

test("green: テストが通らなければ refactor に進めない／順番は飛ばせない", () => {
  const root = projectInImplement();
  tdd(root, "start", "001-T-01");
  assert.match(tdd(root, "green").err, /red.*の段階です/);
  write(root, "tests/a.test.js", TEST_BODY);
  tdd(root, "red");
  assert.match(tdd(root, "green").err, /まだ通りません/);
  assert.match(tdd(root, "refactor").err, /green.*の段階です/);
});

test("back: 理由つきで green から red に戻れる。戻るとテストを直せる", () => {
  const root = projectInImplement();
  tdd(root, "start", "001-T-01");
  write(root, "tests/a.test.js", TEST_BODY);
  tdd(root, "red");
  assert.equal(tdd(root, "back").code, 1, "理由が必要");
  assert.equal(tdd(root, "back", "--reason", "テストの前提が違った").code, 0);
  assert.equal(edit(root, "tests/a.test.js").denied, false);
  assert.equal(h.state(root).features["001-login"].tdd["001-T-01"].step, "red");
});

test("reset-base: back の直後だけ、製品コードの基準を取り直せる（行末の違いは別物にしない）", () => {
  const root = projectInImplement();
  tdd(root, "start", "001-T-01");
  assert.match(tdd(root, "reset-base", "--reason", "x").err, /back で red に戻った直後だけ/);
  write(root, "tests/a.test.js", TEST_BODY);
  tdd(root, "red");
  assert.match(tdd(root, "reset-base", "--reason", "x").err, /「red」の検証はできません/);
  write(root, "src/a.txt", "ok\n");
  assert.equal(tdd(root, "green").code, 0);
  assert.equal(tdd(root, "back", "--reason", "テストを直す").code, 0);
  // 行末だけの違いでは製品コードの変更にならない
  write(root, "src/a.txt", "ok\r\n");
  assert.doesNotMatch(tdd(root, "red").err || "", /製品コードを変えられません/);
  assert.equal(tdd(root, "reset-base").code, 1, "理由が必要");
  // 中身を変えたら red は止まるが、reset-base で取り直せる
  write(root, "src/a.txt", "changed\n");
  assert.match(tdd(root, "red").err, /製品コードを変えられません/);
  const r = tdd(root, "reset-base", "--reason", "整形で基準がずれた");
  assert.equal(r.code, 0);
  assert.match(r.out, /src\/a\.txt/);
  assert.doesNotMatch(tdd(root, "red").err || "", /製品コードを変えられません/);
});

test("タスクを始めていないときはコードを書けない。1つずつ進め、依存が終わるまで次は始められない", () => {
  const root = projectInImplement();
  assert.equal(edit(root, "src/app.js").denied, true);
  assert.equal(edit(root, "specs/constitution.md").denied, false, "成果物の置き場は対象外");
  assert.match(tdd(root, "start", "001-T-02").err, /001-T-01 が終わってから/);
  tdd(root, "start", "001-T-01");
  assert.match(tdd(root, "start", "001-T-01").err, /まだ終わっていません/);
  assert.match(tdd(root, "start", "001-T-99").err, /tasks.md にありません/);
});

test("test_command が空なら始められない", () => {
  const root = projectInImplement();
  const cfg = path.join(root, ".ai-dev", "config.json");
  const config = JSON.parse(fs.readFileSync(cfg, "utf8"));
  config.test_command = "";
  fs.writeFileSync(cfg, JSON.stringify(config));
  assert.match(tdd(root, "start", "001-T-01").err, /test_command が空/);
});

test("実装の承認: 未完了でも質問は出せるが「承認」は記録されない。全部終わると承認が記録される", () => {
  const root = projectInImplement();
  assert.equal(h.ask(root, "001", "implement").denied, false);
  const ng = h.answer(root, "001", "implement", "承認");
  assert.match(ng.context, /記録していません/);
  assert.equal(h.state(root).features["001-login"].phase, "implement");
  for (const [id, tf, src] of [["001-T-01", "tests/a.test.js", "src/a.txt"], ["001-T-02", "tests/b.test.js", "src/b.txt"]]) {
    assert.equal(tdd(root, "start", id).code, 0, id);
    write(root, tf, id === "001-T-01" ? TEST_BODY : "// 紐づく ID なし\n");
    assert.equal(tdd(root, "red").code, 0, id);
    write(root, src, "ok");
    assert.equal(tdd(root, "green").code, 0, id);
    assert.equal(tdd(root, "refactor").code, 0, id);
  }
  assert.equal(h.ask(root, "001", "implement").denied, false);
  h.answer(root, "001", "implement", "承認");
  const f = h.state(root).features["001-login"];
  assert.ok(f.approved.includes("implement"));
  assert.equal(f.phase, "review");
});

test("実装から差し戻すと tasks に戻り、TDD の記録は作り直される", () => {
  const root = projectInImplement();
  tdd(root, "start", "001-T-01");
  h.answer(root, "001", "implement", "差し戻し");
  const f = h.state(root).features["001-login"];
  assert.equal(f.phase, "tasks");
  assert.equal(f.tdd, undefined);
});

test("未完了のタスクがあっても「差し戻し」で tasks に戻れる", () => {
  const root = projectInImplement();
  tdd(root, "start", "001-T-01");
  assert.equal(h.ask(root, "001", "implement").denied, false);
  h.answer(root, "001", "implement", "差し戻し");
  assert.equal(h.state(root).features["001-login"].phase, "tasks");
});

test("red --waive: 最初から通るテストを、理由つきで免除して green に進める", () => {
  const root = projectInImplement();
  write(root, "src/a.txt", "もうある");
  h.git(root, "add", "-A");
  h.git(root, "-c", "user.name=t", "-c", "user.email=t@e.com", "commit", "-q", "-m", "pre");
  tdd(root, "start", "001-T-01");
  write(root, "tests/a.test.js", TEST_BODY);
  assert.match(tdd(root, "red", "--waive").err, /理由が必要/);
  const r = tdd(root, "red", "--waive", "既存の成果物の検査だけ");
  assert.equal(r.code, 0, r.err + r.out);
  const e = h.state(root).features["001-login"].tdd["001-T-01"];
  assert.equal(e.step, "green");
  assert.equal(e.history.pop().event, "red-waived");
});

test("state.js rewind: 人が差し戻しを選んだ直後だけ使える", () => {
  const root = projectInImplement();
  const ng = h.node(root, "state.js", ["rewind", "tasks", "--reason", "x"]);
  assert.equal(ng.code, 1);
  assert.match(ng.err, /直後にだけ/);
  h.answer(root, "001", "implement", "差し戻し");
  const ok = h.node(root, "state.js", ["rewind", "requirements", "--reason", "AC が足りない"]);
  assert.equal(ok.code, 0, ok.err);
  assert.equal(h.state(root).features["001-login"].phase, "requirements");
  assert.equal(h.node(root, "state.js", ["rewind", "spec", "--reason", "二度目"]).code, 1);
});

test("state.js amend: 凍結後の補足を amendments.md に記録する（成果物は変えない）", () => {
  const root = projectInImplement();
  const r = h.node(root, "state.js", ["amend", "001-AC-01-01", "--note", "人の確認が要る", "--reason", "自動では確かめきれない"]);
  assert.equal(r.code, 0, r.err);
  assert.match(h.read(root, "specs/001-login/amendments.md"), /001-AC-01-01 \| 人の確認が要る/);
  assert.equal(edit(root, "specs/001-login/amendments.md").denied, true);
  assert.match(h.node(root, "state.js", ["show"]).out, /凍結後の補足: 1件/);
});

test("red: 「人が確認」の AC は、テストに ID がなくてもよい（トレースのためにタスクの対象に載せても止まらない）", () => {
  const root = projectInImplement();
  const req = path.join(root, "specs/001-login/requirements.md");
  fs.writeFileSync(req, fs.readFileSync(req, "utf8").replace("正常系 | | | | 自動テスト", "正常系 | | | | 人が確認"));
  assert.equal(tdd(root, "start", "001-T-01").code, 0);
  write(root, "tests/a.test.js", "// 001-AC-01-02 001-AC-01-03 001-SPEC-01\n"); // 001-AC-01-01（人が確認）は入れない
  const r = tdd(root, "red");
  assert.equal(r.code, 0, r.err + r.out);
  // 自動テストの AC の ID が足りなければ、これまでどおり止まる
  const root2 = projectInImplement();
  tdd(root2, "start", "001-T-01");
  write(root2, "tests/a.test.js", "// 001-AC-01-02 001-AC-01-03 001-SPEC-01\n");
  assert.match(tdd(root2, "red").err, /001-AC-01-01/);
});

test("red: lint が通らないテストは red として記録しない（green で初めて分かって back、を避ける）", () => {
  const root = projectInImplement();
  const cfg = path.join(root, ".ai-dev", "config.json");
  const set = (cmd) => fs.writeFileSync(cfg, JSON.stringify({ ...JSON.parse(fs.readFileSync(cfg, "utf8")), lint_command: cmd }));
  tdd(root, "start", "001-T-01");
  write(root, "tests/a.test.js", TEST_BODY);
  set("node -e \"process.exit(1)\"");
  const ng = tdd(root, "red");
  assert.equal(ng.code, 1);
  assert.match(ng.err, /lint が通りません/);
  assert.equal(h.state(root).features["001-login"].tdd["001-T-01"].step, "red");
  set("node -e \"process.exit(0)\"");
  assert.equal(tdd(root, "red").code, 0);
  assert.equal(h.state(root).features["001-login"].tdd["001-T-01"].step, "green");
});

test("答えの表記ゆれ（差戻・差戻し・中断）も、差し戻し・一時中断として受け付ける", () => {
  const root = projectInImplement();
  h.answer(root, "001", "implement", "差戻");
  assert.equal(h.state(root).features["001-login"].phase, "tasks");
  const root2 = projectInImplement();
  h.answer(root2, "001", "implement", "中断");
  assert.equal(h.state(root2).features["001-login"].status, "paused");
});

test("red --waive: 文書の記録だけのタスク（テストのファイルも AC・SPEC もない）は、テストなしで免除できる", () => {
  const root = projectInImplement("\n| 001-T-03 | 文書だけ | | | | なし |");
  assert.equal(tdd(root, "start", "001-T-03").code, 0);
  const ng = tdd(root, "red");
  assert.match(ng.err, /テストが書かれていません/);
  assert.match(ng.err, /文書の記録だけ/);
  const r = tdd(root, "red", "--waive", "文書の記録だけで、失敗するテストを書けない");
  assert.equal(r.code, 0, r.err + r.out);
  const e = h.state(root).features["001-login"].tdd["001-T-03"];
  assert.equal(e.step, "green");
  assert.equal(e.history.pop().event, "red-waived");
});

test("red --waive: テストのあるタスクは、テストなしでは免除できない", () => {
  const root = projectInImplement();
  tdd(root, "start", "001-T-01");
  const r = tdd(root, "red", "--waive", "理由");
  assert.notEqual(r.code, 0);
  assert.match(r.err, /テストが書かれていません/);
  assert.doesNotMatch(r.err, /文書の記録だけ/);
});

test("red: ID はアンダースコア区切り（test_001_AC_01_01）でも対応づく", () => {
  const root = projectInImplement();
  tdd(root, "start", "001-T-01");
  write(root, "tests/a.test.js", "// test_001_AC_01_01 test_001_ac_01_02 test_001_AC_01_03 001_SPEC_01\n");
  const r = tdd(root, "red");
  assert.equal(r.code, 0, r.err + r.out);
  assert.match(r.out, /red を確認/);
});

test("add-fix: Git Bash のパス変換で化けたタイトルは止める", () => {
  const root = projectInImplement();
  tdd(root, "start", "001-T-01");
  write(root, "tests/a.test.js", TEST_BODY);
  tdd(root, "red");
  write(root, "src/a.txt", "ok");
  tdd(root, "green");
  tdd(root, "refactor");
  const r = tdd(root, "add-fix", "--title", "C:/Program Files/Git/assets の注記", "--prevent", "テスト", "--ac", "001-AC-01-01");
  assert.notEqual(r.code, 0);
  assert.match(r.err, /MSYS_NO_PATHCONV/);
});

test("add-fix: --test のファイル名は、文字の s で分割されない（スペース・カンマ・読点で区切る）", () => {
  const root = projectInImplement();
  tdd(root, "start", "001-T-01");
  write(root, "tests/a.test.js", TEST_BODY);
  tdd(root, "red");
  write(root, "src/a.txt", "ok");
  tdd(root, "green");
  tdd(root, "refactor");
  const r = tdd(root, "add-fix", "--title", "x", "--prevent", "テスト", "--ac", "001-AC-01-01", "--test", "tests/test_startup.py, tests/b.test.js");
  assert.equal(r.code, 0, r.err);
  const f = h.state(root).features["001-login"].tdd["001-F-01"].fix;
  assert.deepEqual(f.testFiles, ["tests/test_startup.py", "tests/b.test.js"]);
});
