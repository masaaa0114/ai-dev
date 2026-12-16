// 新しい流れ（入口・出口と高リスクだけ人が承認）への移行で残っていた、継ぎ目の不具合と文書のずれを確かめる。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const h = require("./helpers");

const REPO = path.join(__dirname, "..");
// state.js を動かす。
const st = (root, ...a) => h.node(root, "state.js", a);
// state.json の 001-login の記録を返す。
const feature = (root) => h.state(root).features["001-login"];

// state.json をテストの都合で書き換える（工程を飛ばして、確かめたい状態を作るため）。
function patchState(root, fn) {
  const file = path.join(root, ".ai-dev", "state.json");
  const s = JSON.parse(fs.readFileSync(file, "utf8"));
  fn(s.features["001-login"], s);
  fs.writeFileSync(file, JSON.stringify(s, null, 2));
}

// 機能を作り、要望書・要件定義・spec を承認して、plan の工程まで進める。
function toPlan() {
  const root = h.makeProject();
  st(root, "new", "login");
  h.answer(root, "001", "request", "承認");
  st(root, "start");
  assert.equal(st(root, "advance").code, 0);
  st(root, "start");
  h.answer(root, "001", "spec", "承認");
  assert.equal(st(root, "start").code, 0);
  assert.equal(feature(root).phase, "plan");
  return root;
}

// plan.md の EDIT の範囲の中を書き換える（LOCK は壊さない）。
function touchPlan(root) {
  const plan = path.join(root, "specs/001-login/plan.md");
  const text = fs.readFileSync(plan, "utf8").replace(/(<!-- EDIT:[\w-]+ -->\r?\n)/, "$1- 書き足し\n");
  fs.writeFileSync(plan, text);
}

// レビューから差し戻した直後（戻り先をまだ選んでいない）にする。
function rewoundFromReview(root) {
  patchState(root, (f) => {
    f.phase = "review";
    f.status = "in_progress";
  });
  h.answer(root, "001", "review", "差し戻し");
  assert.equal(feature(root).rewind_pending, true);
  assert.equal(feature(root).phase, "implement");
}

test("高リスクの plan: 別の AI の確認がない・不合格・plan.md が変わったあとは、承認の質問を出せない", () => {
  const root = toPlan();
  assert.match(h.ask(root, "001", "plan").reason || "", /確認がありません/);
  h.writeVerdict(root, "plan-verdict.md", "ai-dev:plan-check", "判定: 不合格\n");
  assert.match(h.ask(root, "001", "plan").reason || "", /合格していません/);
  fs.writeFileSync(path.join(root, "specs/001-login/plan-verdict.md"), "判定: 合格\n");
  assert.match(h.ask(root, "001", "plan").reason || "", /書いた内容ではありません/, "シェルで書き換えた判定は信じない");
  h.writeVerdict(root, "plan-verdict.md", "ai-dev:plan-check", "判定: 合格\n");
  const ok = h.ask(root, "001", "plan");
  assert.equal(ok.denied, false, ok.reason);
  touchPlan(root);
  assert.match(h.ask(root, "001", "plan").reason || "", /plan\.md が変わっています/, "確認のあとに plan.md を変えたら、確認し直す");
  // フックを通らずに答えが届いても、「承認」は記録しない。
  h.answer(root, "001", "plan", "承認");
  assert.equal(feature(root).phase, "plan");
  assert.ok(!feature(root).approved.includes("plan"));
  assert.ok(!feature(root).history.some((x) => x.phase === "plan"), "記録しなかった承認は履歴にも残さない");
});

test("plan の鮮度: 判定のあとに plan.md の中身が変わると advance できない（時刻ではなく中身で比べる）", () => {
  const root = toPlan();
  h.writeVerdict(root, "plan-verdict.md", "ai-dev:plan-check", "判定: 合格\n");
  const plan = path.join(root, "specs/001-login/plan.md");
  const original = fs.readFileSync(plan, "utf8");
  touchPlan(root);
  assert.match(st(root, "advance").err, /plan\.md が変わっています/);
  // 中身を戻せば、時刻が新しくても同じ確認とみなす。
  fs.writeFileSync(plan, original);
  const later = new Date(Date.now() + 60_000);
  fs.utimesSync(plan, later, later);
  assert.doesNotMatch(st(root, "advance").err, /plan\.md が変わっています|確認がありません/);
});

test("差し戻しの直後: 戻り先を決めるまで advance も承認の質問もできない", () => {
  const root = h.projectInImplement();
  rewoundFromReview(root);
  assert.match(st(root, "advance").err, /差し戻しの直後/);
  const q = h.ask(root, "001", "implement");
  assert.equal(q.denied, true);
  assert.match(q.reason, /差し戻しの直後/);
  assert.equal(h.rewind(root, "001").denied, false, "戻り先の質問は出せる");
  h.answerRewind(root, "001", "implement");
  assert.ok(!feature(root).rewind_pending);
  assert.match(st(root, "advance").err, /終わっていないタスク/, "戻り先を決めたあとは、ふつうの確認に進む");
});

test("承認を記録できないときは、履歴を増やさず rewind_pending も消さない", () => {
  const root = h.projectInImplement();
  rewoundFromReview(root);
  const before = feature(root).history.length;
  const r = h.answer(root, "001", "implement", "承認");
  assert.match(r.context || "", /記録していません/);
  assert.equal(feature(root).history.length, before);
  assert.equal(feature(root).rewind_pending, true);
  assert.equal(feature(root).phase, "implement");
});

test("UI設計の再オープン: 中断したあと、実装の工程のままでも ui start で再開できる", () => {
  const root = h.projectInImplement();
  assert.match(st(root, "ui", "start").err, /spec のとき/, "UI設計を新しく始められるのは spec の工程だけ");
  patchState(root, (f) => {
    f.ui = { status: "approved", started_at: new Date().toISOString(), approved_at: new Date().toISOString() };
  });
  rewoundFromReview(root);
  h.answerRewind(root, "001", "ui");
  assert.equal(feature(root).ui.status, "in_progress");
  h.answer(root, "001", "ui", "一時中断");
  assert.equal(feature(root).ui.status, "paused");
  const r = st(root, "ui", "start");
  assert.equal(r.code, 0, r.err);
  assert.equal(feature(root).ui.status, "in_progress");
  assert.equal(feature(root).phase, "implement", "工程は変えない");
});

test("add-fix: --prevent は必須。--fix-of の機能では、修正元の AC も指定できる", () => {
  const root = h.projectInImplement();
  const req = h.read(root, "specs/001-login/requirements.md").replace(/001-/g, "009-");
  fs.mkdirSync(path.join(root, "specs/009-old"), { recursive: true });
  fs.writeFileSync(path.join(root, "specs/009-old/requirements.md"), req);
  const add = (...a) => h.node(root, "tdd.js", ["add-fix", "--title", "直す", ...a]);
  assert.match(add("--ac", "001-AC-01-01").err, /--prevent/);
  assert.match(add("--ac", "009-AC-01-01", "--prevent", "テストを足す").err, /requirements\.md にない AC/);
  patchState(root, (f) => {
    f.fix_of = "009-old";
  });
  const r = add("--ac", "009-AC-01-01", "--prevent", "テストを足す");
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(feature(root).tdd["001-F-01"].fix.acs, ["009-AC-01-01"]);
});

test("pr: PR の説明に、変えた画面と項目・画面の写真・人に見てほしいところ・使った AI の欄がある", () => {
  const root = h.makeProject();
  st(root, "new", "login");
  patchState(root, (f) => {
    f.status = "done";
    f.phase = "acceptance";
  });
  assert.equal(st(root, "pr").code, 0);
  const pr = h.read(root, "specs/001-login/pr.md");
  for (const head of ["## 何のためか", "## 変えた画面と項目", "## 画面の写真", "## リスク", "## 人に見てほしいところ（3つまで）", "## テストと確認の結果", "## 元に戻す方法", "## 使った AI"]) {
    assert.ok(pr.includes(head), head);
  }
});

// ---- 文書（スキル・エージェント）が新しい流れと実装に合っているか ----
const doc = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");
// 文書の中の start から end までの部分を取り出す。
const section = (text, start, end) => {
  const i = text.indexOf(start);
  assert.ok(i >= 0, start);
  const j = end ? text.indexOf(end, i + start.length) : -1;
  return text.slice(i, j < 0 ? undefined : j);
};

test("文書: add-fix の例には、必須の --prevent が入っている", () => {
  const files = ["skills/dev/SKILL.md", "agents/implement.md", "agents/review.md", "scripts/tdd.js", "scripts/state.js", "scripts/hooks/post-tool.js", "docs/spec-overview.md"];
  for (const f of files) {
    for (const line of doc(f).split("\n")) {
      if (/add-fix\s+--title/.test(line)) assert.match(line, /--prevent/, `${f}: ${line.trim()}`);
    }
  }
});

test("文書: dev スキルの工程ごとの説明（§5）が、§1.2 の新しい流れと食い違わない", () => {
  const skill = doc("skills/dev/SKILL.md");
  const s5 = section(skill, "## 5. 工程ごとの進め方", "## 6.");
  assert.match(s5, /state\.js" advance/, "§5 にも advance の進め方がある");
  assert.match(s5, /ai-dev:plan-check/, "§5 にも plan-check の呼び出しがある");
  assert.doesNotMatch(s5, /requirements の承認のあと/, "requirements は単独で承認しない");
  const rv = section(s5, "### review", "### acceptance");
  assert.doesNotMatch(rv, /承認の質問はフックに止められ/, "review は問題があっても質問は出せる（「承認」だけ記録されない）");
  assert.match(rv, /review-verdict\.md/);
});

test("文書: 要件定義は spec の承認まで直せる、という前提にそろっている", () => {
  const spec = doc("agents/spec.md");
  assert.doesNotMatch(spec, /requirements\.md`?（承認済み）/);
  assert.doesNotMatch(spec, /承認済みの成果物（requirements\.md など）は凍結/);
  assert.match(spec, /UI設計は使わない/, "進行役が決めた「UI設計は使わない」を聞き直さない");
  for (const f of ["skills/ui/SKILL.md", "agents/ui-designer.md"]) {
    assert.doesNotMatch(doc(f), /requirements が承認済み|承認済みの成果物（request・requirements・spec）/, f);
  }
});

test("文書: エージェントの番号付きのルールは、すべて <rules> の中にある", () => {
  for (const f of fs.readdirSync(path.join(REPO, "agents"))) {
    const text = doc(`agents/${f}`);
    const end = text.indexOf("</rules>");
    if (end < 0) continue;
    const after = text.slice(end + "</rules>".length);
    const next = after.search(/^## /m);
    assert.doesNotMatch(after.slice(0, next < 0 ? undefined : next), /^\d+\.\s/m, `agents/${f}: </rules> の外に番号付きのルールがある`);
  }
});

test("文書: レビューの手順に、判定ファイルを書くステップがある。back は green・refactor から", () => {
  assert.match(section(doc("agents/review.md"), "## 手順", "## 進行役への報告"), /review-verdict\.md/);
  assert.doesNotMatch(doc("agents/implement.md"), /戻れるのは green → red だけ/);
  assert.doesNotMatch(doc("scripts/hooks/pre-tool.js") + doc("scripts/tdd.js"), /green の段階で node tdd\.js back/);
});
