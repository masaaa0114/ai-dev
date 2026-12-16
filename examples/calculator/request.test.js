// 要望書（examples/calculator/request.md）そのものの確認。
// 承認の前に機械が止める条件（scripts/lib/request-check.js）を通るか、要望の各項目が書かれているかを見る。
// 実行: node --test examples/calculator/request.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { checkRequest } = require("../../scripts/lib/request-check");
const { editBlock } = require("../../scripts/lib/trace");

const TEXT = fs.readFileSync(path.join(__dirname, "request.md"), "utf8");
const want = editBlock(TEXT, "want");
const notes = editBlock(TEXT, "notes");

test("REQ-DOC-01 要望書が承認前の確認（request-check）を通る", () => {
  const r = checkRequest(TEXT);
  assert.deepEqual(r.errors, []);
});

test("REQ-DOC-02 「やりたいこと」と「背景」が空でない", () => {
  assert.ok(want.trim());
  assert.ok(editBlock(TEXT, "background").trim());
});

const ITEMS = [
  ["R1 ブラウザで使える", want, /ブラウザ/],
  ["R2 数字ボタン", want, /数字ボタン/],
  ["R3 四則演算", want, /足し算.*引き算.*掛け算.*割り算/],
  ["R4 「=」で結果", want, /「=」/],
  ["R5 「C」で全消去", want, /「C」/],
  ["R6 小数", want, /小数/],
  ["R7 フォント切り替え", want, /フォント/],
  ["R8 15桁", want, /15桁/],
  ["R9 0除算でエラー表示", notes, /0 で割った/],
  ["R10 サーバー・DBなし", notes, /サーバーやデータベースは使わない/],
];
for (const [name, block, re] of ITEMS) {
  test(`REQ-DOC-03 要望の項目が書かれている: ${name}`, () => assert.match(block, re));
}

test("REQ-DOC-04 決定ログに追加の決定（フォント・15桁）が残っている", () => {
  const log = editBlock(TEXT, "decision-log");
  assert.match(log, /フォント/);
  assert.match(log, /15桁/);
});
