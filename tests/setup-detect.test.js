// 準備のコマンド: 言語ごとの自動検出と、まちがった入力（SET-03〜12）。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const h = require("./helpers");

const PYPROJECT = '[project.optional-dependencies]\ndev = ["pytest", "pytest-cov", "ruff"]\n';
const PACKAGE = JSON.stringify({ scripts: { test: "x", coverage: "x", lint: "x" } });
const PYTHON = ["python -m pytest", "python -m pytest --cov", "python -m ruff check ."];

// 準備をしていないプロジェクトを作り、指定したファイルを置く。
function project(files = {}) {
  const root = h.makeProject({ setup: false });
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(root, name), text);
  return root;
}

// detect を動かし、案に出たコマンドと理由を返す。ファイルを作らないことも確かめる。
function detect(files) {
  const root = project(files);
  const r = h.node(root, "setup.js", ["detect"]);
  assert.equal(r.code, 0, r.err);
  assert.equal(fs.existsSync(path.join(root, ".ai-dev")), false, "detect はファイルを作らない");
  const { config, reasons } = JSON.parse(r.out);
  return { commands: [config.test_command, config.coverage_command, config.lint_command], reasons };
}

// apply が断られ、途中のファイルが残らないことを確かめる。
function rejected(files, args, message) {
  const root = project(files);
  const r = h.node(root, "setup.js", ["apply", ...args]);
  assert.equal(r.code, 1);
  assert.match(r.err, message);
  assert.equal(fs.existsSync(path.join(root, ".ai-dev")), false, "途中のファイルを残さない");
}

test("SET-03 どちらもない: 空にして、人に聞くと伝える", () => {
  const r = detect({});
  assert.deepEqual(r.commands, ["", "", ""]);
  for (const k of ["test_command", "lint_command", "coverage_command"]) assert.match(r.reasons[k], /見つからなかった/);
});

test("SET-04・05 Python: pyproject.toml に書かれた道具だけを案に出す", () => {
  assert.deepEqual(detect({ "pyproject.toml": PYPROJECT }).commands, PYTHON);
  assert.deepEqual(detect({ "pyproject.toml": '[project]\nname = "x"\n' }).commands, ["", "", ""]);
  const multi = '[project.optional-dependencies]\ndev = ["pytest", "pytest-cov", "pytest-xdist"]\n';
  assert.deepEqual(detect({ "pyproject.toml": multi }).commands, ["python -m pytest -n auto", "python -m pytest -n auto --cov", ""]);
});

test("SET-06〜08 Node: scripts と c8 から案を出す。{} でも例外にならない", () => {
  assert.deepEqual(detect({ "package.json": PACKAGE }).commands, ["npm test", "npm run coverage", "npm run lint"]);
  assert.deepEqual(detect({ "package.json": JSON.stringify({ scripts: { test: "x" }, devDependencies: { c8: "1" } }) }).commands, ["npm test", "npx c8 npm test", ""]);
  assert.deepEqual(detect({ "package.json": "{}" }).commands, ["", "", ""]);
});

test("SET-09 Python と Node の両方: Python を優先する", () => {
  assert.deepEqual(detect({ "pyproject.toml": PYPROJECT, "package.json": PACKAGE }).commands, PYTHON);
});

test("SET-10 壊れた package.json: 断り、途中のファイルを残さない", () => {
  rejected({ "package.json": "{ 壊れている" }, [], /JSON/);
});

test("SET-11 --set: 文字列と数値を入れる。知らない引数は無視する", () => {
  const root = project();
  const r = h.node(root, "setup.js", ["apply", "foo", "--set", "test_command=npm test", "--set", "coverage_min=90"]);
  assert.equal(r.code, 0, r.err);
  const config = JSON.parse(h.read(root, ".ai-dev/config.json"));
  assert.equal(config.test_command, "npm test");
  assert.strictEqual(config.coverage_min, 90);
  assert.equal("foo" in config, false);
});

test("SET-12 --set の形がまちがっている: 断り、途中のファイルを残さない", () => {
  rejected({}, ["--set"], /key=value の形/);
  rejected({}, ["--set", "abc"], /key=value の形/);
});
