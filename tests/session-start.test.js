// SessionStart のフック（SES-01〜04）。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const h = require("./helpers");

// SessionStart のフックを動かす。
const start = (root) => h.hook(root, "session-start.js", { hook_event_name: "SessionStart" });

test("SES-01 準備していないプロジェクト: 何も出さない", () => {
  const r = start(h.makeProject({ setup: false }));
  assert.equal(r.code, 0);
  assert.equal(r.context, null);
});

test("SES-02〜04 準備済み: 機能なし → 作業中の機能あり → state.json が壊れている", () => {
  const root = h.makeProject();
  const none = start(root);
  assert.equal(none.code, 0);
  assert.match(none.context, /scripts: .*\/scripts$/, "scripts の場所だけを知らせる");
  assert.doesNotMatch(none.context, /作業中の機能/);

  assert.equal(h.node(root, "state.js", ["new", "login"]).code, 0);
  const some = start(root);
  assert.equal(some.code, 0);
  assert.match(some.context, /作業中の機能: 001-login（要望書（request）・作業中）/);
  assert.match(some.context, /\/ai-dev:dev/);

  const log = path.join(root, ".ai-dev", "hook-errors.log");
  assert.equal(fs.existsSync(log), false);
  fs.writeFileSync(path.join(root, ".ai-dev", "state.json"), "{ 壊れている");
  const broken = start(root);
  assert.equal(broken.code, 0, "会話の開始は止めない");
  assert.equal(broken.context, null);
  assert.match(fs.readFileSync(log, "utf8"), /JSON/);
});
