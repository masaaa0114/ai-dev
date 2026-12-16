// LOCK の範囲のチェック（lib/lock.js）のテスト。EDIT の範囲の中だけを変えたものは通り、見出し・EDIT の印・範囲の外を変えると止まること、テンプレートの {{NNN}}・{{feature}} が埋まることを確かめる。
const test = require("node:test");
const assert = require("node:assert");
const { render, checkLock } = require("../scripts/lib/lock");

const TPL = "# 題：{{feature}}\n\n## 1\n<!-- EDIT:a -->\n<!-- /EDIT:a -->\n\n## 2\n<!-- EDIT:b -->\n例 {{NNN}}-REQ-01\n<!-- /EDIT:b -->\n";
const rendered = render(TPL, { NNN: "001", feature: "001-x" });

test("EDIT の範囲の中だけを変えたものは通る", () => {
  const doc = rendered.replace("<!-- EDIT:a -->\n", "<!-- EDIT:a -->\n本文\n複数行\n");
  assert.equal(checkLock(rendered, doc).ok, true);
});

test("改行が CRLF でも通る", () => {
  assert.equal(checkLock(rendered, rendered.replace(/\n/g, "\r\n")).ok, true);
});

test("見出しを変えると止まる", () => {
  const r = checkLock(rendered, rendered.replace("## 2", "## 二"));
  assert.equal(r.ok, false);
  assert.match(r.reason, /LOCK/);
});

test("EDIT の印を消すと止まる", () => {
  assert.equal(checkLock(rendered, rendered.replace("<!-- /EDIT:b -->\n", "")).ok, false);
});

test("EDIT の外に行を足すと止まる", () => {
  assert.equal(checkLock(rendered, rendered + "おまけ\n").ok, false);
});

test("{{NNN}} と {{feature}} が埋められる", () => {
  assert.match(rendered, /# 題：001-x/);
  assert.match(rendered, /001-REQ-01/);
});
