// レビューと受け入れの工程のテスト。機械チェック（AC とテストの対応・blocker・カバレッジ・コードの鮮度）、受け入れの項目、差し戻しと修正タスク（add-fix）の流れを確かめる。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const h = require("./helpers");
const review = require("../scripts/lib/review");

// tdd.js を動かす。
const tdd = (root, ...args) => h.node(root, "tdd.js", args);
// review.js を動かす。
const rv = (root, ...args) => h.node(root, "review.js", args);
// state.js verify を動かす。
const verify = (root, ...args) => h.node(root, "state.js", ["verify", ...args]);
// ファイルを書く（フォルダがなければ作る）。
const write = (root, rel, text) => {
  const f = path.join(root, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};
const TEST_BODY = "// 001-AC-01-01 001-AC-01-02 001-AC-01-03 001-SPEC-01\n";
const REVIEW = "specs/001-login/review.md";
// すべての変更をコミットする。
const commitAll = (root, msg) => {
  h.git(root, "add", "-A");
  h.git(root, "-c", "user.name=t", "-c", "user.email=t@e.com", "commit", "-q", "-m", msg);
};

// タスクを1つ、red → green → refactor で終わらせる。
function doTask(root, id, testFile, body, src) {
  assert.equal(tdd(root, "start", id).code, 0, id);
  write(root, testFile, body);
  assert.equal(tdd(root, "red").code, 0, `${id} red`);
  write(root, src, "ok");
  assert.equal(tdd(root, "green").code, 0, `${id} green`);
  assert.equal(tdd(root, "refactor").code, 0, `${id} refactor`);
}

// 実装を終えて承認し、レビューの工程を始めたところまで進める。
function projectInReview() {
  const root = h.projectInImplement();
  doTask(root, "001-T-01", "tests/a.test.js", TEST_BODY, "src/a.txt");
  doTask(root, "001-T-02", "tests/b.test.js", "// 紐づく ID なし\n", "src/b.txt");
  assert.equal(h.ask(root, "001", "implement").denied, false);
  h.answer(root, "001", "implement", "承認");
  assert.equal(h.node(root, "state.js", ["start"]).code, 0);
  assert.equal(h.state(root).features["001-login"].phase, "review");
  return root;
}

// review.md の指摘の表に1行足す。
function setFinding(root, row) {
  const f = path.join(root, REVIEW);
  const t = fs.readFileSync(f, "utf8").replace(/(<!-- EDIT:findings -->\n[^\n]*\n[^\n]*\n)/, `$1${row}\n`);
  fs.writeFileSync(f, t);
}

test("review: 機械チェックを通ると、承認を求められ、承認すると受け入れに進む", () => {
  const root = projectInReview();
  assert.equal(h.ask(root, "001", "review").denied, false, "質問は出せる（人が「差し戻し」を選べるように）");
  assert.match(h.answer(root, "001", "review", "承認").context, /記録できません/, "チェック前の「承認」は記録しない");
  assert.equal(h.state(root).features["001-login"].phase, "review");
  const r = rv(root, "check");
  assert.equal(r.code, 0, r.out + r.err);
  assert.ok(fs.existsSync(path.join(root, "specs/001-login/review-checks.md")));
  assert.match(h.read(root, "specs/001-login/review-checks.md"), /001-AC-01-01 \| 自動テスト \| tests\/a\.test\.js/);
  assert.equal(h.ask(root, "001", "review").denied, false);
  h.aiReview(root);
  h.answer(root, "001", "review", "承認");
  assert.equal(h.state(root).features["001-login"].phase, "acceptance");
});

test("review: AC を確かめるテストがないと止まる。「人が確認」にすれば通る", () => {
  const root = projectInReview();
  const req = path.join(root, "specs/001-login/requirements.md");
  fs.writeFileSync(req, fs.readFileSync(req, "utf8").replace("| 001-AC-01-03", "| 001-AC-01-04 | 001-REQ-01 | 境界値 | | | | 自動テスト | |\n| 001-AC-01-03"));
  const ng = rv(root, "check");
  assert.equal(ng.code, 1);
  assert.match(ng.out, /001-AC-01-04 を確かめるテストがありません/);
  h.aiReview(root);
  h.answer(root, "001", "review", "承認");
  assert.equal(h.state(root).features["001-login"].phase, "review", "問題があるあいだは「承認」を記録しない");
  // review.md で「人が確認」に切り替える
  const f = path.join(root, REVIEW);
  fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(/(<!-- EDIT:manual -->\n[^\n]*\n[^\n]*\n)/, "$1| 001-AC-01-04 | 見た目の確認 |\n"));
  assert.equal(rv(root, "check").code, 0);
});

test("review: 未解決の blocker があると止まる。解決済みにすれば通る", () => {
  const root = projectInReview();
  setFinding(root, "| 001-R-01 | blocker | 入力の検証がない | src/a.js:3 | 001-AC-01-02 | コード | 未解決 |");
  const ng = rv(root, "check");
  assert.equal(ng.code, 1);
  assert.match(ng.out, /未解決の blocker: 001-R-01/);
  const f = path.join(root, REVIEW);
  fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace("コード | 未解決 |", "コード | 解決済み |"));
  assert.equal(rv(root, "check").code, 0);
  assert.equal(h.ask(root, "001", "review").denied, false);
});

test("review: 機械チェックのあとにコードが変わると、承認を求められない", () => {
  const root = projectInReview();
  assert.equal(rv(root, "check").code, 0);
  write(root, "src/extra.txt", "あとから足した");
  commitAll(root, "after check");
  assert.equal(h.ask(root, "001", "review").denied, false, "質問は出せる");
  const ng = h.answer(root, "001", "review", "承認");
  assert.match(ng.context, /コードが変わっています/);
  assert.equal(h.state(root).features["001-login"].phase, "review", "「承認」は記録しない");
});

test("review の間はコードもテストも直せない。自動で作るファイルも直接書けない", () => {
  const root = projectInReview();
  const edit = (p) => h.hook(root, "pre-tool.js", { tool_name: "Write", tool_input: { file_path: path.join(root, p), content: "x" } }).denied;
  assert.equal(edit("src/a.txt"), true);
  assert.equal(edit("tests/a.test.js"), true);
  assert.equal(edit("specs/001-login/review-checks.md"), true);
  assert.equal(edit("specs/001-login/acceptance.md"), true);
});

test("カバレッジ: 基準を下回ると止まる／読み取れなければ警告", () => {
  assert.equal(review.parseCoverage("TOTAL   100   10   90%"), 90);
  assert.equal(review.parseCoverage("All files |   85.7 |  80 |"), 85.7);
  assert.equal(review.parseCoverage("ℹ all files |  95.12 |    78.57 |  100.00 | "), 95.12, "Node 標準のカバレッジ");
  assert.equal(review.parseCoverage("なにもない"), null);
  const root = projectInReview();
  const cfg = path.join(root, ".ai-dev", "config.json");
  const set = (o) => fs.writeFileSync(cfg, JSON.stringify({ ...JSON.parse(fs.readFileSync(cfg, "utf8")), ...o }));
  set({ coverage_command: "node -e \"console.log('TOTAL 100 50 50%')\"", coverage_min: 80 });
  const ng = rv(root, "check");
  assert.equal(ng.code, 1);
  assert.match(ng.out, /カバレッジが足りません: 50%/);
  set({ coverage_min: 40 });
  assert.equal(rv(root, "check").code, 0);
  set({ coverage_command: "node -e \"console.log('数字なし')\"" });
  const w = rv(root, "check");
  assert.equal(w.code, 0);
  assert.match(w.out, /読み取れませんでした/);
});

test("acceptance: 自動テストの AC と人が確認する AC に分かれ、承認すると完了になる", () => {
  const root = projectInReview();
  const req = path.join(root, "specs/001-login/requirements.md");
  fs.writeFileSync(req, fs.readFileSync(req, "utf8").replace("正常系 | | | | 自動テスト", "正常系 | | | | 人が確認"));
  assert.equal(h.node(root, "state.js", ["start"]).code, 0, "review の途中でも start は同じ工程を続けるだけ");
  assert.equal(rv(root, "check").code, 0);
  h.aiReview(root);
  h.answer(root, "001", "review", "承認");
  commitAll(root, "approve review");
  const s = h.node(root, "state.js", ["start"]);
  assert.equal(s.code, 0, s.err);
  const doc = h.read(root, "specs/001-login/acceptance.md");
  assert.match(doc, /\| 001-AC-01-02 \|.*\| tests\/a\.test\.js \| ✓ 通る \|/);
  assert.match(doc, /- \[ \] 001-AC-01-01/);
  assert.equal(h.ask(root, "001", "acceptance").denied, false);
  // 人が確認する項目に結果がないあいだは、「承認」を記録しない
  assert.match(h.answer(root, "001", "acceptance", "承認").context, /まだ結果がありません: 001-AC-01-01/);
  assert.equal(h.state(root).features["001-login"].status, "in_progress");
  // 不合格があると記録しない。合格にすると記録できる
  const ng = verify(root, "001-AC-01-01", "fail");
  assert.equal(ng.code, 1, "不合格には理由が要る");
  assert.equal(verify(root, "001-AC-01-01", "fail", "--reason", "表示が違う").code, 0);
  assert.match(h.read(root, "specs/001-login/acceptance.md"), /- \[ \] 001-AC-01-01.*✗ 不合格.*表示が違う/);
  assert.match(h.answer(root, "001", "acceptance", "承認").context, /不合格の項目があるため/);
  assert.equal(verify(root, "001-AC-01-01", "pass").code, 0);
  assert.match(h.read(root, "specs/001-login/acceptance.md"), /- \[x\] 001-AC-01-01.*✓ 合格/);
  assert.equal(verify(root, "001-AC-01-02", "pass").code, 1, "自動テストの AC は対象外");
  h.answer(root, "001", "acceptance", "承認");
  const f = h.state(root).features["001-login"];
  assert.equal(f.status, "done");
  assert.ok(f.approved.includes("acceptance"));
});

test("acceptance を始めるには、今のコードでレビューの機械チェックが通っている必要がある", () => {
  const root = projectInReview();
  h.node(root, "state.js", ["start"]);
  // review を飛ばして受け入れにはできない（承認の質問が止まる）
  assert.equal(h.ask(root, "001", "acceptance").denied, true);
});

test("差し戻し: レビューからは実装に戻り、戻り先を聞かれる。tasks を選ぶと承認が取り消される", () => {
  const root = projectInReview();
  assert.equal(h.rewind(root, "001", {}).denied, true, "差し戻しの直後でなければ聞けない");
  h.answer(root, "001", "review", "差し戻し");
  let f = h.state(root).features["001-login"];
  assert.equal(f.phase, "implement");
  assert.equal(f.rewind_pending, true);
  assert.equal(h.rewind(root, "001", {}).denied, false);
  assert.equal(h.rewind(root, "001", { answers: { x: "tasks" } }).denied, true, "答えを先に入れられない");
  const r = h.answerRewind(root, "001", "tasks（タスクの切り方・抜け）");
  assert.match(r.context, /tasks/);
  f = h.state(root).features["001-login"];
  assert.equal(f.phase, "tasks");
  assert.equal(f.status, "in_progress");
  assert.equal(f.tdd, undefined);
  assert.ok(!f.approved.includes("tasks"));
  assert.ok(f.approved.includes("plan"));
  assert.equal(f.rewind_pending, undefined);
});

test("差し戻し → implement: 修正タスク（F-xx）を足して TDD で直し、また承認できる", () => {
  const root = projectInReview();
  h.answer(root, "001", "review", "差し戻し");
  h.answerRewind(root, "001", "implement（コードの修正）");
  const f0 = h.state(root).features["001-login"];
  assert.equal(f0.phase, "implement");
  assert.equal(f0.tdd["001-T-01"].step, "done", "完了したタスクの記録は残る");
  // 実装の承認は、修正タスクが終わるまで求められない
  assert.match(tdd(root, "add-fix", "--title", "x", "--prevent", "t", "--ac", "001-AC-99-99").err, /requirements.md にない AC/);
  const a = tdd(root, "add-fix", "--title", "入力の検証を足す", "--prevent", "テストを足す", "--ac", "001-AC-01-02", "--finding", "001-R-01");
  assert.equal(a.code, 0, a.err);
  assert.match(h.answer(root, "001", "implement", "承認").context, /記録していません/);
  doTask(root, "001-F-01", "tests/fix.test.js", "// 001-AC-01-02 検証がないと失敗する\n", "src/fix.txt");
  assert.equal(h.ask(root, "001", "implement").denied, false);
  h.answer(root, "001", "implement", "承認");
  assert.equal(h.state(root).features["001-login"].phase, "review");
  assert.equal(h.node(root, "state.js", ["start"]).code, 0);
  assert.equal(rv(root, "check").code, 0);
});

test("差し戻し: 受け入れからも実装に戻り、戻り先を聞かれる", () => {
  const root = projectInReview();
  assert.equal(rv(root, "check").code, 0);
  h.aiReview(root);
  h.answer(root, "001", "review", "承認");
  commitAll(root, "approve review");
  assert.equal(h.node(root, "state.js", ["start"]).code, 0);
  h.answer(root, "001", "acceptance", "差し戻し");
  const f = h.state(root).features["001-login"];
  assert.equal(f.phase, "implement");
  assert.equal(f.rewind_pending, true);
  assert.equal(f.review_check, undefined);
});

test("修正タスクの指定が足りないと追加できない", () => {
  const root = projectInReview();
  h.answer(root, "001", "review", "差し戻し");
  assert.match(tdd(root, "add-fix", "--ac", "001-AC-01-01").err, /--title/);
  assert.match(tdd(root, "add-fix", "--title", "x", "--prevent", "t").err, /--ac か --spec/);
});
