// audit-kit: install.js と audit.js の段階の流れ（一時フォルダに小さなアプリを作って動かす）。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const KIT = path.join(__dirname, "..", "audit-kit");

function sh(cwd, cmd, ...args) {
  // 親の node --test の印が子の node --test に伝わると、結果が正しく出ないので外す。
  const env = { ...process.env, AUDIT_ROOT: "" };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", env });
  return { code: r.status, out: r.stdout + r.stderr };
}
const git = (cwd, ...a) => sh(cwd, "git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...a);
const audit = (app, ...a) => sh(app, process.execPath, path.join(app, ".audit", "bin", "audit.js"), ...a);

function write(app, rel, text) {
  const p = path.join(app, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
}
function commit(app, msg) {
  git(app, "add", "-A");
  git(app, "commit", "-q", "-m", msg);
}

// 要望書つきの小さなアプリ（add の割り算に不具合がある）に、キットを置いて返す。
function makeApp() {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), "audit-app-"));
  git(app, "init", "-q");
  write(app, "request.md", "# 要望書\n足し算ができる。\n");
  write(app, "package.json", JSON.stringify({ scripts: { test: "node --test t.test.js" } }));
  write(app, "calc.js", "exports.add = (a, b) => a + b;\n");
  write(app, "t.test.js", "const t=require('node:test');const a=require('node:assert');t('add',()=>a.equal(require('./calc').add(1,2),3));\n");
  const r = sh(app, process.execPath, path.join(KIT, "install.js"), app);
  assert.equal(r.code, 0, r.out);
  commit(app, "init");
  return app;
}

test("install は検査の記録を上書きしない", () => {
  const app = makeApp();
  assert.equal(audit(app, "init").code, 0);
  const before = fs.readFileSync(path.join(app, ".audit", "state.json"), "utf8");
  assert.equal(sh(app, process.execPath, path.join(KIT, "install.js"), app).code, 0);
  assert.equal(fs.readFileSync(path.join(app, ".audit", "state.json"), "utf8"), before);
  assert.ok(fs.existsSync(path.join(app, ".claude", "skills", "audit", "SKILL.md")));
  assert.ok(fs.existsSync(path.join(app, ".claude", "agents", "audit-reviewer.md")));
});

test("install はこのリポジトリ自身と存在しないフォルダを断る", () => {
  assert.notEqual(sh(KIT, process.execPath, path.join(KIT, "install.js"), path.join(KIT, "..")).code, 0);
  assert.notEqual(sh(KIT, process.execPath, path.join(KIT, "install.js"), path.join(os.tmpdir(), "no-such-dir-xyz")).code, 0);
});

test("init は要望書とテストコマンドを見つける。要望書がなければ断る", () => {
  const app = makeApp();
  const r = audit(app, "init");
  assert.equal(r.code, 0, r.out);
  const s = JSON.parse(fs.readFileSync(path.join(app, ".audit", "state.json"), "utf8"));
  assert.equal(s.request, "request.md");
  assert.equal(s.config.test, "npm test");
  assert.notEqual(audit(app, "init").code, 0);

  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "audit-empty-"));
  git(empty, "init", "-q");
  sh(empty, process.execPath, path.join(KIT, "install.js"), empty);
  assert.match(audit(empty, "init").out, /要望書が見つかりません/);
});

test("intake は want が1件もないと閉じられない", () => {
  const app = makeApp();
  audit(app, "init");
  assert.notEqual(audit(app, "stage", "done").code, 0);
  audit(app, "item", "add", "want", "足し算ができる");
  assert.equal(audit(app, "stage", "done").code, 0);
});

test("met には根拠が要る。判定のない要求があると requirements は閉じられない", () => {
  const app = makeApp();
  audit(app, "init");
  audit(app, "item", "add", "want", "足し算ができる");
  audit(app, "item", "add", "out", "履歴は作らない");
  audit(app, "stage", "done");
  assert.notEqual(audit(app, "item", "verdict", "R-01", "met").code, 0);
  assert.notEqual(audit(app, "item", "verdict", "X-01", "met", "x").code, 0, "out に met は使えない");
  assert.equal(audit(app, "item", "verdict", "R-01", "met", "calc.js:1").code, 0);
  assert.match(audit(app, "stage", "done").out, /X-01 の判定がありません/);
  audit(app, "item", "verdict", "X-01", "ok", "履歴の処理がない");
  assert.equal(audit(app, "stage", "done").code, 0);
});

test("unclear のままでは requirements を閉じられない", () => {
  const app = makeApp();
  audit(app, "init");
  audit(app, "item", "add", "want", "足し算ができる");
  audit(app, "stage", "done");
  audit(app, "item", "verdict", "R-01", "unclear");
  assert.match(audit(app, "stage", "done").out, /unclear/);
});

test("check の失敗は指摘になり、直してコミットするまで fix できず、直せば mechanical を閉じられる", () => {
  const app = makeApp();
  audit(app, "init");
  audit(app, "item", "add", "want", "足し算ができる");
  audit(app, "stage", "done");
  audit(app, "item", "verdict", "R-01", "met", "calc.js:1");
  audit(app, "stage", "done");

  write(app, "calc.js", "exports.add = (a, b) => a - b;\n");
  commit(app, "break");
  const c = audit(app, "check");
  assert.equal(c.code, 1, c.out);
  assert.match(audit(app, "finding", "list").out, /F-01 \[high\/bug\/mechanical\] open/);
  assert.match(audit(app, "stage", "done").out, /未対応の指摘 F-01/);

  // 直していない（コミットが進んでいない）fix は断る
  assert.match(audit(app, "finding", "fix", "F-01").out, /コミットが進んでいません/);
  // 直したが未コミットも断る
  write(app, "calc.js", "exports.add = (a, b) => a + b;\n");
  assert.match(audit(app, "finding", "fix", "F-01").out, /コミットしていない変更/);

  commit(app, "fix add");
  assert.equal(audit(app, "finding", "fix", "F-01", "足し算に戻した").code, 0);
  // check をやり直すまで閉じられない
  assert.match(audit(app, "stage", "done").out, /もう一度 check/);
  assert.equal(audit(app, "check").code, 0);
  assert.equal(audit(app, "stage", "done").code, 0);
});

test("構文エラーも check が指摘にする", () => {
  const app = makeApp();
  audit(app, "init", "--test", "");
  write(app, "bad.js", "const = ;\n");
  commit(app, "bad");
  const c = audit(app, "check");
  assert.equal(c.code, 1);
  assert.match(audit(app, "finding", "list").out, /bad\.js.*構文エラー/);
});

test("bugs は全ファイルをレビューするまで閉じられない。先送りには理由が要る", () => {
  const app = makeApp();
  audit(app, "init");
  audit(app, "item", "add", "want", "足し算ができる");
  audit(app, "stage", "done");
  audit(app, "item", "verdict", "R-01", "met", "calc.js:1");
  audit(app, "stage", "done");
  audit(app, "check");
  audit(app, "stage", "done");

  assert.match(audit(app, "files", "--next", "5").out, /calc\.js/);
  assert.doesNotMatch(audit(app, "files").out, /t\.test\.js/, "テストはレビュー対象に入れない");
  assert.match(audit(app, "stage", "done").out, /未レビューのファイルが 1 件/);

  assert.equal(audit(app, "finding", "add", "medium", "bug", "calc.js:1", "桁あふれの扱いがない").code, 0);
  assert.notEqual(audit(app, "reviewed", "nope.js").code, 0);
  audit(app, "reviewed", "calc.js");
  assert.match(audit(app, "stage", "done").out, /F-01/);
  assert.notEqual(audit(app, "finding", "defer", "F-01").code, 0, "理由なしの先送りは断る");
  assert.equal(audit(app, "finding", "defer", "F-01", "要望外。ユーザー了承").code, 0);
  assert.equal(audit(app, "stage", "done").code, 0);
});

test("最後まで通ると report ができ、partial のまま対応のない要求は final で止まる", () => {
  const app = makeApp();
  audit(app, "init");
  audit(app, "item", "add", "want", "足し算ができる");
  audit(app, "stage", "done");
  audit(app, "item", "verdict", "R-01", "partial", "calc.js:1 小数が丸まる");
  audit(app, "stage", "done");
  audit(app, "check");
  audit(app, "stage", "done");
  audit(app, "reviewed", "calc.js");
  audit(app, "stage", "done");
  audit(app, "check");
  assert.match(audit(app, "stage", "done").out, /R-01 は partial のまま/);

  audit(app, "item", "verdict", "R-01", "met", "calc.js:1 確認した");
  assert.equal(audit(app, "stage", "done").code, 0);
  assert.match(audit(app, "status").out, /すべての段階が終わりました/);
  assert.equal(audit(app, "report").code, 0);
  assert.match(fs.readFileSync(path.join(app, ".audit", "report.md"), "utf8"), /R-01 \| want \| met/);
});
