const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const h = require("./helpers");

// 「tests/X.test.js に対応する src/X.txt があればテストが通る」という偽のテストコマンドで、TDD の段階を確かめる。
function projectInImplement() {
  const root = h.makeProject();
  fs.mkdirSync(path.join(root, ".ai-dev"), { recursive: true });
  fs.writeFileSync(path.join(root, ".ai-dev", "fake-test.js"), "const fs=require('fs');const t=fs.existsSync('tests')?fs.readdirSync('tests'):[];process.exit(t.every((f)=>fs.existsSync('src/'+f.split('.')[0]+'.txt'))?0:1)\n");
  const cfg = path.join(root, ".ai-dev", "config.json");
  const config = JSON.parse(fs.readFileSync(cfg, "utf8"));
  config.test_command = "node .ai-dev/fake-test.js";
  fs.writeFileSync(cfg, JSON.stringify(config));
  h.node(root, "state.js", ["new", "login"]);
  for (const p of ["request", "requirements", "spec", "plan", "tasks"]) {
    if (p !== "request") h.node(root, "state.js", ["start"]);
    if (p === "tasks") {
      const file = path.join(root, "specs/001-login/tasks.md");
      fs.writeFileSync(
        file,
        fs.readFileSync(file, "utf8").replace(
          "| 001-T-01 | | | | | なし |",
          "| 001-T-01 | 表示する | 001-AC-01-01<br>001-AC-01-02<br>001-AC-01-03 | 001-SPEC-01 | tests/a.test.js | なし |\n| 001-T-02 | 後で | | | tests/b.test.js | 001-T-01 |",
        ),
      );
    }
    h.answer(root, "001", p, "承認");
  }
  assert.equal(h.node(root, "state.js", ["start"]).code, 0);
  return root;
}

const tdd = (root, ...args) => h.node(root, "tdd.js", args);
const write = (root, rel, text) => {
  const f = path.join(root, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};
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
  assert.match(r.err, /red ではありません/);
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

test("実装の承認: 終わっていないタスクがあると求められない。全部終わると求められて、記録される", () => {
  const root = projectInImplement();
  const ng = h.ask(root, "001", "implement");
  assert.equal(ng.denied, true);
  assert.match(ng.reason, /001-T-01/);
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
