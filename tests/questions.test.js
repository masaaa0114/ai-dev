// 質問集（docs/question-context.md）と「質問の記録」の確認。人に聞いていない質問が残ったまま先へ進めないことを確かめる。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const h = require("./helpers");
const p = require("./light-project");
const q = require("../scripts/lib/questions");

const GUIDE = fs.readFileSync(path.join(__dirname, "..", "docs", "templates", "question-context.md"), "utf8");
const HEAD = "| 番号 | 聞いたこと | 状態 | 答え |\n| --- | --- | --- | --- |";
// 「質問の記録」の欄だけの成果物を作る。
const record = (...rows) => `<!-- EDIT:questions -->\n${[HEAD, ...rows].join("\n")}\n<!-- /EDIT:questions -->\n`;
const check = (kind, ...rows) => q.check(GUIDE, record(...rows), kind);
// 質問集の質問すべてに答えた行。
const answered = (kind) => q.listQuestions(GUIDE, kind).map((x) => `| ${x.id} | ${x.ask} | 回答 | 答え |`);
const REST = "| 残り | | スキップ | |";

test("質問集: 3つの工程に質問があり、番号が重ならない", () => {
  const ids = Object.keys(q.KINDS).flatMap((k) => {
    const list = q.listQuestions(GUIDE, k);
    assert.ok(list.length > 0 && list.every((x) => x.ask), k);
    return list.map((x) => x.id);
  });
  assert.equal(new Set(ids).size, ids.length);
});

test("質問の記録: 聞いていない質問を見つけ、すべて答えるとなくなる", () => {
  const all = q.listQuestions(GUIDE, "request").length;
  assert.equal(check("request").open.length, all, "記録が空");
  assert.deepEqual(check("request", "| R-01 | だれ | 回答 | 自分だけ |").open.length, all - 1);
  assert.deepEqual(check("request", "| R-01 | だれ | 未回答 | |").open.length, all, "未回答は聞いたことにならない");
  assert.deepEqual(check("request", ...answered("request")), { open: [], errors: [] });
});

test("質問の記録: 1つだけのスキップ、残りすべてのスキップ、理由つきの対象外で解消する", () => {
  const [first, ...others] = answered("plan");
  assert.equal(check("plan", ...others).open.length, 1, first);
  assert.deepEqual(check("plan", "| D-01 | どこに置くか | スキップ | |", ...others), { open: [], errors: [] });
  assert.deepEqual(check("plan", REST), { open: [], errors: [] });
  assert.deepEqual(check("ui", "| 残り | | 対象外 | 画面がない |"), { open: [], errors: [] });
});

test("質問の記録: 答えのない回答・理由のない対象外・知らない状態・番号の重なりは止める", () => {
  for (const [row, re] of [
    ["| R-01 | だれ | 回答 | |", /答えが空/],
    ["| R-01 | だれ | 対象外 | |", /理由が空/],
    ["| R-01 | だれ | たぶん | 自分 |", /使えません/],
    ["| R-01 | だれ | 回答 | a |\n| R-01 | だれ | 回答 | b |", /重なって/],
    ["| | だれ | 回答 | a |", /番号のない/],
  ]) assert.match(check("request", row, REST).errors.join(), re);
  assert.match(check("ui", "| 残り | | 対象外 | |").errors.join(), /残り/);
});

test("質問の記録: AI が足した質問も、答えが出るまで残る", () => {
  assert.deepEqual(check("request", ...answered("request"), "| 追加-01 | 並び順は | 未回答 | |").open, [{ id: "追加-01", ask: "並び順は" }]);
});

test("質問の記録: 欄のない古い成果物は止めない", () => {
  assert.deepEqual(q.check(GUIDE, "# 要望書\n", "request"), { open: [], errors: [] });
});

test("要望書: 質問が残っていると承認の質問も記録も止まり、スキップすれば通る", () => {
  const root = p.lightProject();
  const want = "利用者が「追加」を押すと、一覧の先頭に1件増える。";
  const background = "紙のメモだと買い忘れがあるため。";
  const question = "[approve:001:request] テスト";
  const ti = { questions: [{ question, header: "承認", options: [], multiSelect: false }] };
  const ask = () => h.hook(root, "pre-tool.js", { tool_name: "AskUserQuestion", tool_input: ti });
  p.doc(root, "request.md", { want, background });
  assert.match(ask().reason || "", /人に聞いていない質問が .*R-01/);
  const full = { ...ti, answers: { [question]: "承認" } };
  assert.match(h.hook(root, "post-tool.js", { tool_name: "AskUserQuestion", tool_input: full, tool_response: full }).context, /記録できません/);
  assert.deepEqual(p.feature(root).approved, []);
  const r = h.node(root, "state.js", ["questions"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /docs[\\/]question-context\.md/, "プロジェクトの質問集を使う");
  assert.match(r.err, /R-01/);
  p.doc(root, "request.md", { want, background, questions: `${HEAD}\n${REST}` });
  assert.equal(h.node(root, "state.js", ["questions"]).code, 0);
  assert.equal(ask().denied, false);
});

// 設定（config.json）の question_context を変える。undefined なら行ごと消す（前の版で準備したプロジェクト）。
function setContext(root, value) {
  const file = path.join(root, ".ai-dev/config.json");
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), question_context: value }));
}
const OWN = "docs/question-context.md";
const ask = (root) => h.node(root, "state.js", ["questions", "request"]);

test("質問集: 準備で編集できるファイルが置かれ、人が足した・消した質問がすぐ効く", () => {
  const root = p.lightProject();
  assert.equal(JSON.parse(h.read(root, ".ai-dev/config.json")).question_context, OWN);
  const text = h.read(root, OWN).replace(/\r\n/g, "\n");
  p.write(root, OWN, text.replace(/\| R-01 .*\n/, "").replace("<!-- /QUESTIONS:request -->", "| R-90 | 店ごとに分けるか | 集計できない |\n<!-- /QUESTIONS:request -->"));
  const r = ask(root).err;
  assert.match(r, /R-90 店ごとに分けるか/);
  assert.doesNotMatch(r, /R-01/);
});

test("質問集: 設定のパスを変えると、そのファイルを読む（プロジェクトの外の絶対パスも）", () => {
  const root = p.lightProject();
  const mine = "<!-- QUESTIONS:request -->\n| 番号 | 聞くこと | 困ること |\n| --- | --- | --- |\n| 店-1 | 店の名前 | 困る |\n<!-- /QUESTIONS:request -->\n";
  p.write(root, "my/q.md", mine);
  setContext(root, "my/q.md");
  assert.match(ask(root).err, /1件あります。\n- 店-1 店の名前/);
  const outside = path.join(fs.mkdtempSync(path.join(require("os").tmpdir(), "ai-dev-q-")), "shared.md");
  fs.writeFileSync(outside, mine.replace("店-1", "共有-1"));
  setContext(root, outside);
  assert.match(ask(root).err, /共有-1/);
});

test("質問集: 設定したファイルがない・印がない・番号がない・重なるときは、理由を出して止める", () => {
  const root = p.lightProject();
  setContext(root, "docs/typo.md");
  assert.match(ask(root).err, /typo\.md がありません.*question_context/);
  const base = GUIDE.replace(/\r\n/g, "\n");
  setContext(root, OWN);
  for (const [text, re] of [
    ["# 空\n", /印/],
    [base.replace("| R-02 |", "| |"), /番号のない質問/],
    [base.replace("| R-02 |", "| R-01 |"), /R-01 が重なって/],
  ]) {
    p.write(root, OWN, text);
    assert.match(ask(root).err, re);
  }
});

test("質問集: 前の版のプロジェクトはプラグインのものを使い、sync-templates で置ける（編集したものは上書きしない）", () => {
  const root = p.lightProject();
  setContext(root, undefined);
  fs.rmSync(path.join(root, OWN));
  assert.match(ask(root).err, /R-01/);
  assert.match(h.node(root, "setup.js", ["sync-templates"]).out, /question-context\.md を置きました/);
  fs.appendFileSync(path.join(root, OWN), "\n人のメモ\n");
  h.node(root, "setup.js", ["sync-templates", "--overwrite"]);
  assert.match(h.read(root, OWN), /人のメモ/);
});

test("質問集: AI が編集ツールで変えるときは人に許可を求め、シェルでは変えられない。読むのは自由", () => {
  const root = p.lightProject();
  const pre = (tool_name, tool_input) => h.hook(root, "pre-tool.js", { tool_name, tool_input });
  const file_path = path.join(root, OWN);
  assert.equal(pre("Write", { file_path, content: "x" }).asked, true);
  assert.equal(pre("Edit", { file_path: path.join(root, "docs/decisions.md"), old_string: "a", new_string: "b" }).asked, false, "ほかの文書は今までどおり");
  assert.match(pre("Bash", { command: `echo x > ${OWN}` }).reason || "", /質問集/);
  assert.equal(pre("Bash", { command: `cat ${OWN}` }).denied, false);
  setContext(root, "my/q.md");
  assert.equal(pre("Write", { file_path: path.join(root, "my/q.md"), content: "x" }).asked, true, "設定で変えた場所も守る");
});

test("実装計画: 質問が残っていると、低リスクで確認が合格でも advance できない", () => {
  const root = p.lightProject();
  p.doc(root, "requirements.md");
  p.doc(root, "spec.md");
  const files = "| ファイル | 何をするか | 対象SPEC |\n| --- | --- | --- |\n| src/a.js | 作る | 001-SPEC-01 |";
  p.at(root, "plan", { approved: ["request", "requirements", "spec"] });
  // 補助の writeVerdict は空の記録を埋めるので、未回答の行を入れておく。
  p.doc(root, "plan.md", { files, questions: `${HEAD}\n| D-01 | どこに置くか | 未回答 | |` });
  h.writeVerdict(root, "plan-verdict.md", "ai-dev:plan-check", "判定: 合格\n");
  assert.match(h.node(root, "state.js", ["advance"]).err, /人に聞いていない質問.*D-01/);
  p.doc(root, "plan.md", { files, questions: `${HEAD}\n${REST}` });
  h.writeVerdict(root, "plan-verdict.md", "ai-dev:plan-check", "判定: 合格\n");
  const r = h.node(root, "state.js", ["advance"]);
  assert.equal(r.code, 0, r.err);
});

test("UI設計: 質問が残っていると承認の質問を出せない", () => {
  const root = p.lightProject();
  p.doc(root, "requirements.md");
  p.at(root, "spec", { approved: ["request"] });
  assert.equal(h.node(root, "state.js", ["ui", "start"]).code, 0);
  const question = "[approve:001:ui] テスト";
  const ask = () => h.hook(root, "pre-tool.js", { tool_name: "AskUserQuestion", tool_input: { questions: [{ question, header: "承認", options: [], multiSelect: false }] } });
  assert.match(ask().reason || "", /人に聞いていない質問が .*U-01/);
  h.skipQuestions(path.join(root, "specs/001-login/ui.md"));
  assert.equal(ask().denied, false);
});
