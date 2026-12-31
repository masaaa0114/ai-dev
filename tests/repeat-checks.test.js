// 同じテストを繰り返さないしくみのテスト。red の test_file_command、変更のない refactor の省略、レビューの coverage_runs_tests と、省いてはいけない場面を確かめる。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const h = require("./helpers");
const light = require("./light-project");
const lib = require("../scripts/lib/tdd");

const BODY = "// 001-AC-01-01 001-AC-01-02 001-AC-01-03 001-SPEC-01\n";
// tdd.js を動かす。
const tdd = (root, ...args) => h.node(root, "tdd.js", args);
// タスクの記録を返す。
const task = (root) => h.state(root).features[light.ID].tdd["001-T-01"];

// config.json の値を変える。
function setConfig(root, values) {
  const file = path.join(root, ".ai-dev", "config.json");
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), ...values }));
}

// 動いた回数を数えるコマンドを作る（記録はプロジェクトの外に置く）。calls() は、動いた順の名前の一覧。
function counter() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-dev-count-"));
  const log = path.join(dir, "log");
  const script = path.join(dir, "run.js");
  // 名前を記録し、src/a.txt がなければ失敗する。
  fs.writeFileSync(script, `const fs=require("fs");fs.appendFileSync(${JSON.stringify(log)},process.argv.slice(2).join(" ")+"\\n");process.exit(fs.existsSync("src/a.txt")?0:1)\n`);
  return {
    cmd: (name) => `node "${script}" ${name}`,
    calls: () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n") : []),
  };
}

// T-01 を始め、テストを書いたところまで進める。
function started(config) {
  const root = h.projectInImplement();
  setConfig(root, config);
  assert.equal(tdd(root, "start", "001-T-01").code, 0);
  light.write(root, "tests/a.test.js", BODY);
  return root;
}

// 命令が成功したことを確かめ、結果を返す。
function ok(r) {
  assert.equal(r.code, 0, r.err + r.out);
  return r;
}

test("red は書いたテストだけ、green は全部、変更のない refactor は何も動かさない", () => {
  const n = counter();
  const root = started({ test_command: n.cmd("all"), test_file_command: n.cmd("file {files}"), lint_command: "" });
  ok(tdd(root, "red"));
  assert.deepEqual(n.calls(), ["file tests/a.test.js"]);
  light.write(root, "src/a.txt", "ok");
  ok(tdd(root, "green"));
  assert.deepEqual(n.calls().slice(1), ["all", "file tests/a.test.js"]);
  const r = ok(tdd(root, "refactor"));
  assert.match(r.out, /テストと lint は省きました/);
  assert.equal(n.calls().length, 3);
  assert.equal(task(root).step, "done");
  assert.equal(task(root).history.at(-1).unchanged, true);
  assert.match(h.git(root, "log", "-1", "--format=%s").stdout, /^refactor\(001-T-01\).*変更なし/);
});

test("refactor: 製品コード・文書・コマンドのどれかが変わっていれば、全部のテストを動かす", () => {
  const changes = {
    製品コード: (root) => light.write(root, "src/a.txt", "整えた"),
    新しいファイル: (root) => light.write(root, "src/new.txt", "x"),
    文書: (root) => light.write(root, "docs/memo.md", "x"),
    コミット済みの変更: (root) => {
      light.write(root, "src/a.txt", "別のコミット");
      light.commitAll(root, "x");
    },
  };
  const n = counter();
  const root = started({ test_command: n.cmd("all"), lint_command: "" });
  ok(tdd(root, "red"));
  light.write(root, "src/a.txt", "ok");
  ok(tdd(root, "green"));
  for (const [name, change] of Object.entries(changes)) {
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), "ai-dev-copy-"));
    fs.cpSync(root, copy, { recursive: true });
    change(copy);
    const before = n.calls().length;
    ok(tdd(copy, "refactor"));
    assert.equal(n.calls().length, before + 1, name);
  }
  // コマンドが変わったときも、前の確認は使わない。
  setConfig(root, { test_command: 'node -e "process.exit(1)"' });
  assert.equal(tdd(root, "refactor").code, 1);
  assert.equal(task(root).step, "refactor");
});

test("refactor: コミットの途中で中身が変わったら（自動整形など）、省かずに確かめる", () => {
  const n = counter();
  const root = started({ test_command: n.cmd("all"), lint_command: "" });
  ok(tdd(root, "red"));
  light.write(root, "src/a.txt", "ok");
  const hookFile = path.join(root, ".git", "hooks", "pre-commit");
  fs.mkdirSync(path.dirname(hookFile), { recursive: true });
  fs.writeFileSync(hookFile, "#!/bin/sh\necho formatted > src/a.txt\ngit add src/a.txt\n", { mode: 0o755 });
  ok(tdd(root, "green"));
  const before = n.calls().length;
  ok(tdd(root, "refactor"));
  assert.equal(n.calls().length, before + 1);
});

test("red: 書いたテストだけでは失敗を確かめられないとき、全部のテストで決める", () => {
  const cases = { 通った: 'node -e "0" {files}', "テストが見つからない": "node -e \"console.log('no tests ran in 0.01s');process.exit(5)\" {files}", 動かせない: "no-such-command-xyz {files}", "{files} がない": 'node -e "process.exit(1)"' };
  const n = counter();
  const base = started({ test_command: n.cmd("all"), lint_command: "" });
  for (const [name, cmd] of Object.entries(cases)) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-dev-copy-"));
    fs.cpSync(base, root, { recursive: true });
    setConfig(root, { test_file_command: cmd });
    const before = n.calls().length;
    ok(tdd(root, "red"));
    assert.equal(n.calls().length, before + 1, name);
    assert.equal(task(root).red_files, undefined, name);
  }
});

test("green: red で使った命令が誤りで失敗していたら、止めて人に直してもらう", () => {
  const n = counter();
  const root = started({ test_command: n.cmd("all"), test_file_command: 'node -e "process.exit(2)" {files}', lint_command: "" });
  ok(tdd(root, "red"));
  light.write(root, "src/a.txt", "ok");
  const r = tdd(root, "green");
  assert.equal(r.code, 1);
  assert.match(r.err, /test_file_command/);
  assert.equal(task(root).step, "green");
  setConfig(root, { test_file_command: "" });
  ok(tdd(root, "green"));
});

test("動かすテストの選び方: 土台・データは除き、危ない文字のある名前は全部のテストに任せる", () => {
  assert.deepEqual(lib.runnableTests(["tests/conftest.py", "tests/helpers.py", "tests/test_data.json", "tests/test_a.py", "check/own.py"], ["check/own.py"]), ["tests/test_a.py", "check/own.py"]);
  assert.deepEqual(lib.runnableTests(["tests/テスト.test.js"]), ["tests/テスト.test.js"]);
  for (const bad of ["tests/a b.test.js", "tests/$(x).test.js", "tests/a;b.test.js", "-x.test.js"]) assert.deepEqual(lib.runnableTests([bad, "tests/ok.test.js"]), [], bad);
});

test("review: coverage_runs_tests が true で計測が通れば、テストは1回だけ。失敗したら test_command も動かす", () => {
  const n = counter();
  const root = light.inReview(["src/a.txt"]);
  const cov = `${n.cmd("cov")} && node -e "console.log('TOTAL 100 5 95%')"`;
  // 設定を変えて機械チェックを動かし、今回動いた命令と結果を返す。
  const check = (values) => {
    setConfig(root, values);
    const before = n.calls().length;
    const r = h.node(root, "review.js", ["check"]);
    return { out: r.out, calls: n.calls().slice(before) };
  };
  let r = check({ test_command: n.cmd("all"), coverage_command: cov, coverage_runs_tests: true });
  assert.deepEqual(r.calls, ["cov"]);
  assert.match(r.out, /テスト全体: 通る（カバレッジの計測と兼ねる）/);
  assert.match(r.out, /カバレッジ: 95%/);
  for (const value of [false, "true", undefined]) assert.deepEqual(check({ coverage_runs_tests: value }).calls, ["cov", "all"], String(value));
  r = check({ coverage_runs_tests: true, coverage_command: 'node -e "process.exit(2)"' });
  assert.deepEqual(r.calls, ["all"]);
  assert.match(r.out, /カバレッジの計測コマンドが失敗しました/);
  r = check({ test_command: "", coverage_command: cov });
  assert.match(r.out, /test_command が空/);
});

test("setup: 案の命令に合わせて設定し、人が命令を変えたら使わない", () => {
  const root = h.makeProject({ setup: false });
  fs.writeFileSync(path.join(root, "pyproject.toml"), 'dev = ["pytest", "pytest-cov"]\n');
  // 準備をして、できた設定の2つの値を返し、次のために消す。
  const apply = (...sets) => {
    ok(h.node(root, "setup.js", ["apply", ...sets.flatMap((s) => ["--set", s])]));
    const c = JSON.parse(h.read(root, ".ai-dev/config.json"));
    fs.rmSync(path.join(root, ".ai-dev"), { recursive: true });
    return [c.test_file_command, c.coverage_runs_tests];
  };
  assert.deepEqual(apply(), ["python -m pytest {files}", true]);
  assert.deepEqual(apply("test_command=make test"), ["", false]);
  assert.deepEqual(apply("coverage_command=make cov"), ["python -m pytest {files}", false]);
  assert.deepEqual(apply("test_command=make test", "test_file_command=make one F={files}", "coverage_runs_tests=true"), ["make one F={files}", true]);
});

test("始める前からある、git に入っていないファイルは、どの段階でもコミットに入れず、refactor の省略も妨げない", () => {
  const n = counter();
  const root = h.projectInImplement();
  setConfig(root, { test_command: n.cmd("all"), test_file_command: "", lint_command: "" });
  light.write(root, "鍵の確認 [1].py", "secret");
  light.write(root, "work/later.py", "x");
  ok(tdd(root, "start", "001-T-01"));
  light.write(root, "tests/a.test.js", BODY);
  assert.match(ok(tdd(root, "red")).out, /コミットに入れていません: .*鍵の確認 \[1\]\.py/);
  light.write(root, "src/a.txt", "ok");
  // 始めたあとにタスクで変えたものは、タスクの変更としてコミットする。
  light.write(root, "work/later.py", "タスクで変えた");
  ok(tdd(root, "green"));
  assert.match(ok(tdd(root, "refactor")).out, /テストと lint は省きました/);
  const files = h.git(root, "ls-files", "-z").stdout.split("\0");
  for (const p of ["src/a.txt", "tests/a.test.js", "work/later.py"]) assert.ok(files.includes(p), p);
  assert.ok(!files.includes("鍵の確認 [1].py"));
  assert.equal(fs.readFileSync(path.join(root, "鍵の確認 [1].py"), "utf8"), "secret");
  assert.equal(task(root).foreign, undefined);
});

test("refactor: 始める前からあるファイルでも、green のあとに変わったら省かない", () => {
  const n = counter();
  const root = h.projectInImplement();
  setConfig(root, { test_command: n.cmd("all"), test_file_command: "", lint_command: "" });
  light.write(root, "memo.py", "1");
  ok(tdd(root, "start", "001-T-01"));
  light.write(root, "tests/a.test.js", BODY);
  ok(tdd(root, "red"));
  light.write(root, "src/a.txt", "ok");
  ok(tdd(root, "green"));
  light.write(root, "memo.py", "2");
  assert.doesNotMatch(ok(tdd(root, "refactor")).out, /省きました/);
});

test("古い設定（項目がない）: 単純な pytest だけ、red の命令とカバレッジの兼用を補う", () => {
  const file = (config) => lib.fileCommand(config, ["tests/test_a.py"]);
  assert.equal(file({ test_command: "python -m pytest" }), "python -m pytest tests/test_a.py");
  assert.equal(file({ test_command: "pytest -q -n auto" }), "pytest tests/test_a.py");
  assert.equal(file({ test_command: "python -m pytest", test_file_command: "" }), null);
  for (const cmd of ["npm test", "python -m pytest tests/unit", "cd app && pytest", undefined]) assert.equal(file({ test_command: cmd }), null, cmd);
  const { coversTests } = require("../scripts/lib/review");
  const base = { test_command: "python -m pytest", coverage_command: "python -m pytest --cov=app --cov-report=term-missing --cov-fail-under=80" };
  assert.equal(coversTests(base), true);
  assert.equal(coversTests({ ...base, coverage_runs_tests: false }), false);
  for (const cov of ["python -m pytest", "python -m pytest --cov=app tests/unit", "python -m pytest --cov=app || true", "python -m pytest --cov=app -k x", "", undefined]) assert.equal(coversTests({ ...base, coverage_command: cov }), false, cov);
  assert.equal(coversTests({ test_command: "npm test", coverage_command: "npm test --cov" }), false);
});
