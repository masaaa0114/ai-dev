// 機能台帳（docs/features.md）: 複数の機能の一覧と順番を、要望書の前に人が承認する流れのテスト。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const h = require("./helpers");
const p = require("./light-project");

const REL = "docs/features.md";
const HEAD = "| 名前 | できるようになること | 依存 |\n| --- | --- | --- |";
const GOOD = ["| login | ログインできる | なし |", "| items | 品物を登録できる | login |", "| report | 集計を見られる | login、items |"];
const QUESTION = "[approve:000:features] 機能台帳を承認しますか？";

// 台帳をひな形から作り、一覧の行を入れる。
function ledger(root, rows = GOOD, head = HEAD) {
  fs.rmSync(path.join(root, REL), { force: true });
  const r = h.node(root, "state.js", ["features", "start"]);
  assert.equal(r.code, 0, r.err);
  const text = h.read(root, REL).replace(/\r\n/g, "\n");
  p.write(root, REL, text.replace(/(<!-- EDIT:features -->\n)[\s\S]*?(<!-- \/EDIT:features -->)/, (m, a, z) => `${a}${[head, ...rows].join("\n")}\n${z}`));
}
const input = (extra = {}) => ({ questions: [{ question: QUESTION, header: "承認", options: [], multiSelect: false }], ...extra });
const ask = (root, extra, more) => h.hook(root, "pre-tool.js", { tool_name: "AskUserQuestion", tool_input: input(extra), ...more });
const answer = (root, label) => {
  const ti = input({ answers: { [QUESTION]: label } });
  return h.hook(root, "post-tool.js", { tool_name: "AskUserQuestion", tool_input: ti, tool_response: ti }).context;
};
const state = (root, ...args) => h.node(root, "state.js", args);
// 機能がまだ1つもない状態にする。
function empty() {
  const root = p.lightProject();
  p.edit(root, (f, s) => Object.assign(s, { current: null, features: {} }));
  fs.rmSync(path.join(root, "specs/001-login"), { recursive: true });
  h.git(root, "switch", "-q", "main");
  h.git(root, "branch", "-D", "feature/001-login");
  return root;
}

test("機能台帳: 台帳がなければ、今までどおり機能を作れる", () => {
  const root = empty();
  assert.match(state(root, "features").out, /機能台帳はありません/);
  assert.match(ask(root).reason, /features start/);
  assert.match(answer(root, "承認"), /記録しませんでした/);
  assert.equal(state(root, "new", "anything").code, 0);
});

test("機能台帳: 承認するまで new は止まり、承認すると一覧の順と依存に沿って作れる", () => {
  const root = empty();
  ledger(root);
  assert.match(state(root, "show").out, /機能台帳があります/);
  assert.match(state(root, "new", "login").err, /未承認/);
  assert.equal(ask(root).denied, false);
  assert.match(answer(root, "承認"), /3件.*次に作る機能: login/s);
  assert.match(h.read(root, "PATH.md"), /これから作る機能[\s\S]*- login[\s\S]*- items[^\n]*依存: login/);
  assert.match(state(root, "new", "other").err, /機能台帳.*にありません/);
  assert.match(state(root, "new", "items").err, /先に login の受け入れ/);
  assert.equal(state(root, "new", "login").code, 0);
  assert.doesNotMatch(h.read(root, "PATH.md"), /- login:/);
  assert.match(state(root, "new", "items").err, /先に login/, "作り始めただけでは依存は終わらない");
  assert.match(state(root, "features").out, /今すぐ作り始められる機能はありません/);
  p.edit(root, (f) => Object.assign(f, { phase: "acceptance", status: "done" }));
  assert.match(state(root, "features").out, /次に作る機能: items/);
  assert.match(state(root, "new", "report").err, /先に items の/);
  assert.equal(state(root, "new", "login-fix", "--fix-of", "001-login").code, 0, "不具合を直す機能は台帳になくてよい");
  assert.equal(state(root, "new", "items").code, 0);
});

test("機能台帳: 承認のあとに一覧を変えると、承認し直すまで new が止まる。決定ログだけなら止まらない", () => {
  const root = empty();
  ledger(root);
  answer(root, "承認");
  const text = h.read(root, REL);
  p.write(root, REL, text.replace("| --- | --- | --- | --- |", "| --- | --- | --- | --- |\n| 2026-12-21 | 決めた | 理由 | 人 |"));
  assert.match(state(root, "features").out, /承認済み/);
  p.write(root, REL, text.replace("ログインできる", "ログインと登録ができる"));
  assert.match(state(root, "features").out, /未承認/);
  assert.match(state(root, "new", "login").err, /未承認/);
  answer(root, "承認");
  assert.equal(state(root, "new", "login").code, 0);
});

test("機能台帳: 差し戻し・修正は承認を取り消し、条件つきの答え・一時中断は承認の状態を変えない", () => {
  const root = empty();
  ledger(root);
  for (const label of ["承認しますが、順番を変えて", "一時中断", "修正", "差し戻し"]) {
    answer(root, label);
    assert.match(state(root, "features").out, /未承認/, label);
  }
  for (const label of ["修正", "差し戻し"]) {
    answer(root, "承認");
    answer(root, "承認しない");
    assert.match(state(root, "features").out, /承認済み/);
    answer(root, label);
    assert.match(state(root, "new", "login").err, /未承認/, label);
  }
});

test("機能台帳: 一覧に問題があると、質問も承認の記録も止まる", () => {
  const root = empty();
  for (const [rows, re, head] of [
    [[], /一覧が空/],
    [["| Login | できる | なし |"], /英小文字/],
    [["| a | できる | なし |", "| a | できる | なし |"], /重なって/],
    [["| a | | なし |"], /できるようになること」が空/],
    [["| a | できる | |"], /「依存」が空/],
    [["| a | できる | zzz |"], /一覧にありません/],
    [["| a | できる | b |", "| b | できる | なし |"], /上の行/],
    [["| a | できる | a |"], /上の行/],
    [["| a | なし |"], /列は/, "| 名前 | 依存 |\n| --- | --- |"],
  ]) {
    ledger(root, rows, head);
    assert.match(ask(root).reason || "", re);
    const r = state(root, "features");
    assert.equal(r.code, 1);
    assert.match(r.err, re);
    assert.match(answer(root, "承認"), /記録できません/);
    assert.equal(h.state(root).feature_list, undefined);
  }
  ledger(root);
  p.write(root, REL, h.read(root, REL).replace("# 機能台帳", "# 一覧"));
  assert.match(ask(root).reason, /LOCK/);
});

test("機能台帳: 答えの先入れ・サブエージェントからの質問と作成は止まる", () => {
  const root = empty();
  ledger(root);
  assert.match(ask(root, { answers: { [QUESTION]: "承認" } }).reason, /answers/);
  assert.match(ask(root, {}, { agent_id: "a1" }).reason, /メインのセッション/);
  const bash = (command) => h.hook(root, "pre-tool.js", { tool_name: "Bash", tool_input: { command }, agent_id: "a1" });
  assert.equal(bash("node x/state.js features start").denied, true);
  assert.equal(bash("node x/state.js features").denied, false);
});

test("機能台帳: 人が書いた別の features.md は上書きせず、止めもしない。承認済みの台帳が消えたら止める", () => {
  const root = empty();
  p.write(root, REL, "# 自分のメモ\n");
  assert.match(state(root, "features", "start").err, /上書きしません/);
  assert.equal(h.read(root, REL), "# 自分のメモ\n");
  assert.equal(state(root, "new", "free").code, 0);
  ledger(root);
  assert.match(state(root, "features", "start").out, /すでにあります/);
  answer(root, "承認");
  fs.rmSync(path.join(root, REL));
  assert.match(state(root, "new", "login").err, /今のブランチにありません/);
  fs.rmSync(path.join(root, ".ai-dev/templates/features.md"));
  assert.match(state(root, "features", "start").err, /sync-templates/);
  assert.match(state(root, "features", "x").err, /使い方/);
});
