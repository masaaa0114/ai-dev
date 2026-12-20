// 要望書の確認: 空の欄・あいまいな言葉・未決の言葉が残っていたら、承認を求められず、「承認」も記録されない。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const h = require("./helpers");
const { checkRequest } = require("../scripts/lib/request-check");

const TEMPLATE = fs.readFileSync(path.join(__dirname, "..", "templates", "request.md"), "utf8").replace(/\r\n/g, "\n").replace(/\{\{feature\}\}/g, "001-memo").replace(/\{\{NNN\}\}/g, "001");

// テンプレートの EDIT の範囲に、指定した中身を入れた要望書を作る。
function doc({ want = "", background = "", outOfScope = "", notes = "", ui = "", log = [] } = {}) {
  const put = (text, tag, value) => (value ? text.replace(new RegExp(`(<!-- EDIT:${tag} -->)\\n`), `$1\n${value}\n`) : text);
  let t = TEMPLATE;
  t = put(t, "want", want);
  t = put(t, "background", background);
  t = put(t, "ui", ui);
  t = put(t, "out-of-scope", outOfScope);
  t = put(t, "notes", notes);
  if (log.length) t = t.replace("| --- | --- | --- | --- |\n", `| --- | --- | --- | --- |\n${log.map((r) => `| 2026-12-16 | ${r} | 理由 | 人 |`).join("\n")}\n`);
  return t;
}

const WANT = "利用者が、一覧画面で「追加」を押して題名（30文字まで）を入れると、一覧の先頭に1件増える。";
const BG = "紙のメモだと、やることを家族で共有できず、買い忘れが週に何度もあるため。";

test("要望書の確認: やりたいこと・背景が具体的に書かれていれば通る", () => {
  assert.deepEqual(checkRequest(doc({ want: WANT, background: BG })), { ok: true, errors: [] });
});

test("要望書の確認: やりたいことが空なら止める", () => {
  const r = checkRequest(doc({ background: BG }));
  assert.equal(r.ok, false);
  assert.match(r.errors.join("\n"), /「やりたいこと」が空/);
});

test("要望書の確認: 背景（なぜやりたいか）が空なら止める", () => {
  const r = checkRequest(doc({ want: WANT }));
  assert.equal(r.ok, false);
  assert.match(r.errors.join("\n"), /「背景・なぜやりたいか」が空/);
});

test("要望書の確認: やりたいこと・やらないこと・補足のあいまいな言葉を止める（行も示す）", () => {
  const r = checkRequest(doc({ want: "シンプルなメモアプリがほしい。", background: BG, outOfScope: "- 共有機能など", notes: "- なるべく軽くしたい" }));
  const all = r.errors.join("\n");
  assert.match(all, /「やりたいこと」にあいまいな言葉「シンプル」.*シンプルなメモアプリ/);
  assert.match(all, /「やらないこと」にあいまいな言葉「など」/);
  assert.match(all, /「補足」にあいまいな言葉「なるべく」/);
});

test("要望書の確認: 未決の言葉は背景にあっても止める", () => {
  const r = checkRequest(doc({ want: WANT, background: "目的は未定" }));
  assert.match(r.errors.join("\n"), /「背景・なぜやりたいか」に決まっていないことを示す言葉「未定」/);
});

test("要望書の確認: 画面のイメージ欄はあいまいでもよい（UI設計の流れで詰める）", () => {
  assert.equal(checkRequest(doc({ want: WANT, background: BG, ui: "シンプルでいい感じの雰囲気" })).ok, true);
});

test("要望書の確認: 決定ログに言葉を「」でくくって書けば解消する（くくらないと解消しない）", () => {
  const want = "シンプルなメモアプリがほしい。保存先は未定。";
  assert.equal(checkRequest(doc({ want, background: BG, log: ["シンプル = 題名だけ", "保存先は localStorage"] })).ok, false);
  assert.equal(checkRequest(doc({ want, background: BG, log: ["「シンプル」= 題名と完了の印だけ", "「保存先は未定」→ localStorage に決めた"] })).ok, true);
});

test("要望書の確認: 「具体的な」は「的な」と見なさない", () => {
  assert.equal(checkRequest(doc({ want: "具体的な件数（10件）を表示する。", background: BG })).ok, true);
});

test("見本の要望書（examples/calculator）: 今のひな形と固定部分が同じで、確認も通る", () => {
  const { render, checkLock } = require("../scripts/lib/lock");
  const read = (...p) => fs.readFileSync(path.join(__dirname, "..", ...p), "utf8");
  const sample = read("examples", "calculator", "request.md");
  assert.deepEqual(checkLock(render(read("templates", "request.md"), { NNN: "001", feature: "001-calculator" }), sample), { ok: true });
  assert.deepEqual(checkRequest(sample), { ok: true, errors: [] });
});

// 準備済みのプロジェクトに、機能 001-memo を作る。
function newFeature() {
  const root = h.makeProject();
  assert.equal(h.node(root, "state.js", ["new", "memo"]).code, 0);
  return root;
}

// 要望書を書きかえる。
function writeRequest(root, text) {
  fs.writeFileSync(path.join(root, "specs/001-memo/request.md"), text);
  h.skipQuestions(path.join(root, "specs/001-memo/request.md"));
}

// 要望書の承認の質問を出そうとした、という入力で pre-tool.js を動かす。
function rawAsk(root) {
  return h.hook(root, "pre-tool.js", { tool_name: "AskUserQuestion", tool_input: { questions: [{ question: "[approve:001:request] テスト", header: "承認", options: [], multiSelect: false }] } });
}

// 要望書の承認の質問に答えた、という入力で post-tool.js を動かす。
function rawAnswer(root, label) {
  const question = "[approve:001:request] テスト";
  const ti = { questions: [{ question, header: "承認", options: [], multiSelect: false }], answers: { [question]: label } };
  return h.hook(root, "post-tool.js", { tool_name: "AskUserQuestion", tool_input: ti, tool_response: ti });
}

test("要望書の承認: 確認が通らないうちは承認の質問を出せず、「承認」も記録しない", () => {
  const root = newFeature();
  const empty = rawAsk(root);
  assert.equal(empty.denied, true);
  assert.match(empty.reason, /やりたいこと/);
  writeRequest(root, doc({ want: "いい感じのメモアプリ", background: BG }));
  assert.match(rawAsk(root).reason, /いい感じ/);
  const r = rawAnswer(root, "承認");
  assert.match(r.context || "", /記録できません/);
  assert.deepEqual(h.state(root).features["001-memo"].approved, []);
  // 一時中断は記録できる
  rawAnswer(root, "一時中断");
  assert.equal(h.state(root).features["001-memo"].phase, "request");
});

test("要望書の承認: 確認が通れば質問を出せ、「承認」を記録する", () => {
  const root = newFeature();
  writeRequest(root, doc({ want: WANT, background: BG }));
  assert.equal(rawAsk(root).denied, false);
  rawAnswer(root, "承認");
  assert.deepEqual(h.state(root).features["001-memo"].approved, ["request"]);
});

test("state.js request-check: 問題を一覧にし、終了コードで知らせる。show にも出る", () => {
  const root = newFeature();
  writeRequest(root, doc({ want: "なるべく速く表示したい" }));
  const bad = h.node(root, "state.js", ["request-check"]);
  assert.equal(bad.code, 1);
  assert.match(bad.err, /背景・なぜやりたいか/);
  assert.match(bad.err, /なるべく/);
  assert.match(h.node(root, "state.js", ["show"]).out, /request\.md: .*なるべく/);
  writeRequest(root, doc({ want: WANT, background: BG }));
  assert.equal(h.node(root, "state.js", ["request-check"]).code, 0);
});
