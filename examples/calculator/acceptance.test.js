// 電卓の要望書（examples/calculator/request.md）の各項目に対する受け入れテスト。
// 実装（examples/calculator/index.html）をブラウザで file:// として開き、ボタンを押して表示を確かめる。
// 実行: node --test examples/calculator/acceptance.test.js
//
// まだ仕様（requirements / spec）がないので、画面の作りは次のように仮に決めている。仕様が決まったら合わせて直す。
//   - 表示欄: #display / [data-testid=display] / .display / output のどれか
//   - ボタン: 表示の文字で探す（0〜9, ., +, −/-, ×/*, ÷//, =, C）
//   - フォント切り替え: ページ内の <select>（選ぶと表示欄の font-family が変わる）
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");
const { chromium } = require("playwright");

const APP = path.join(__dirname, "index.html");
const DISPLAY = "#display, [data-testid=display], .display, output";
const KEYS = { "-": ["−", "-", "ー"], "*": ["×", "*", "x"], "/": ["÷", "/"] };

let browser;
test.before(async () => {
  browser = await chromium.launch();
});
test.after(async () => {
  if (browser) await browser.close();
});

async function open() {
  assert.ok(fs.existsSync(APP), `実装がありません: ${path.relative(process.cwd(), APP)}`);
  const page = await browser.newPage();
  const errors = [];
  const requests = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => requests.push(r.url()));
  await page.goto(pathToFileURL(APP).href);
  return { page, errors, requests };
}

async function press(page, seq) {
  for (const ch of seq) {
    let done = false;
    for (const label of KEYS[ch] || [ch]) {
      const btn = page.getByRole("button", { name: label, exact: true });
      if ((await btn.count()) === 1) {
        await btn.click();
        done = true;
        break;
      }
    }
    assert.ok(done, `ボタン「${ch}」が見つかりません`);
  }
}

async function shown(page) {
  return (await page.locator(DISPLAY).first().textContent()).trim();
}

async function calc(seq) {
  const { page, errors } = await open();
  await press(page, seq);
  const out = await shown(page);
  await page.close();
  assert.deepEqual(errors, [], "画面でエラーが出た");
  return out;
}

test("R1/R10 HTML ファイルを開くだけで動く（外部への通信なし）", async () => {
  const { page, errors, requests } = await open();
  assert.ok(await page.locator(DISPLAY).count(), "表示欄がない");
  assert.deepEqual(errors, []);
  assert.deepEqual(requests.filter((u) => !u.startsWith("file:") && !u.startsWith("data:")), []);
  await page.close();
});

test("R2 数字ボタン 0〜9 を押すと表示される", async () => {
  assert.equal(await calc("1234567890"), "1234567890");
});

test("R3/R4 足し算", async () => assert.equal(await calc("12+7="), "19"));
test("R3/R4 引き算", async () => assert.equal(await calc("5-8="), "-3"));
test("R3/R4 掛け算", async () => assert.equal(await calc("6*7="), "42"));
test("R3/R4 割り算", async () => assert.equal(await calc("9/4="), "2.25"));

test("R5 「C」で入力を全部消す（続けて計算しても前の値が残らない）", async () => {
  assert.match(await calc("12+3C"), /^0?$/);
  assert.equal(await calc("12+3C4+5="), "9");
});

test("R6 小数を計算できる（0.1+0.2 は 0.3 と表示）", async () => {
  assert.equal(await calc("0.1+0.2="), "0.3");
  assert.equal(await calc("1.5*4="), "6");
});

test("R7 数字のフォントを画面上で切り替えられる", async () => {
  const { page } = await open();
  const select = page.locator("select").first();
  assert.ok(await select.count(), "フォントを選ぶ欄がない");
  const font = () => page.locator(DISPLAY).first().evaluate((el) => getComputedStyle(el).fontFamily);
  const before = await font();
  const values = await select.locator("option").evaluateAll((os) => os.map((o) => o.value));
  const other = values.find((v) => v !== (values[0] ?? ""));
  await select.selectOption(other);
  assert.notEqual(await font(), before);
  await page.close();
});

test("R8 15桁まで入力・表示でき、16桁目は入らない", async () => {
  assert.equal(await calc("123456789012345"), "123456789012345");
  assert.equal(await calc("1234567890123456"), "123456789012345");
});

test("R8 15桁の数どうしを計算できる", async () => {
  assert.equal(await calc("999999999999999-1="), "999999999999998");
});

test("R9 0 で割るとエラーとわかる表示を出し、アプリは止まらない", async () => {
  const { page, errors } = await open();
  await press(page, "5/0=");
  assert.match(await shown(page), /エラー|Error|E/);
  await press(page, "C2+2=");
  assert.equal(await shown(page), "4");
  assert.deepEqual(errors, []);
  await page.close();
});
