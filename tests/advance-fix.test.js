// state.js の advance・risk・fix（STA-25〜40）と、カバレッジの境目（K-07〜K-10）。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const h = require("./helpers");
const p = require("./light-project");

// state.js を動かす。
const st = (root, ...args) => h.node(root, "state.js", args);
// 今のコミットの SHA を返す。
const head = (root) => h.git(root, "rev-parse", "HEAD").stdout.trim();

// 断られ、理由が出て、状態が変わらないこと。
function refused(root, args, message) {
  const before = h.read(root, ".ai-dev/state.json");
  const r = st(root, ...args);
  assert.equal(r.code, 1, `${args.join(" ")}: ${r.out}`);
  assert.match(r.err, message);
  assert.equal(h.read(root, ".ai-dev/state.json"), before, "状態は変わらない");
  return r;
}

// 命令が通ることを確かめ、結果を返す。message があれば、出力も確かめる。
function passes(root, args, message) {
  const r = st(root, ...args);
  assert.equal(r.code, 0, r.err);
  if (message) assert.match(r.out, message);
  return r;
}

// 今のコミットの機械チェックが済んだ（ok なら合格）という記録を作る。
const checked = (root, ok = true) => p.edit(root, (f) => (f.review_check = { ok, head: head(root), at: "2026-12-20T00:00:00.000Z" }));
// review.md に、指定した状態の blocker を 1 件書く。
const finding = (root, state) =>
  p.doc(root, "review.md", {
    findings: `| ID | 重大度 | 指摘 | 場所 | 対象AC・SPEC | 原因 | 状態 |\n| --- | --- | --- | --- | --- | --- | --- |\n| 001-R-01 | blocker | 動かない | src/a.js | 001-AC-01-01 | コード | ${state} |`,
  });

// ---------------------------------------------------------------------------
// advance

test("advance: 人の承認がいる工程（要望書・仕様・受け入れ）と、中断中は断る（D-04・D-14）", () => {
  const root = p.lightProject();
  for (const phase of ["request", "spec", "acceptance"]) {
    p.at(root, phase);
    refused(root, ["advance"], /人の承認が必要/);
  }
  p.at(root, "tasks", { status: "paused" });
  refused(root, ["advance"], /作業中の工程ではありません/);
});

test("STA-25 advance: UI設計が未承認なら断る。承認されれば tasks から進む（D-08）", () => {
  const root = p.lightProject();
  p.doc(root, "tasks.md");
  p.at(root, "tasks", { ui: { status: "in_progress" } });
  refused(root, ["advance"], /UI設計が未承認/);
  p.edit(root, (f) => (f.ui.status = "approved"));
  passes(root, ["advance"]);
  assert.equal(p.feature(root).phase, "implement");
  assert.deepEqual(p.feature(root).approved, ["tasks"]);
});

test("STA-26・28・29 advance: 成果物がない・固定部分が壊れている・AC の漏れは断る", () => {
  const root = p.lightProject();
  p.at(root, "requirements");
  refused(root, ["advance"], /成果物 specs\/001-login\/requirements\.md がありません/);

  p.doc(root, "requirements.md");
  const good = h.read(root, "specs/001-login/requirements.md");
  p.write(root, "specs/001-login/requirements.md", good.replace("## 5. ユーザーストーリー", "## 5. 変えた見出し"));
  refused(root, ["advance"], /LOCK/);

  p.write(root, "specs/001-login/requirements.md", good.replace(/(\| 001-REQ-01 \|[^\n]*\n)/, "$1| 001-REQ-02 | 漏れ | US-01 | Must | [確定] |\n"));
  refused(root, ["advance"], /漏れ: 001-REQ-02/);
});

test("STA-27 advance: ひな形の原本がなければ、固定部分の確認を飛ばして進む", () => {
  const root = p.lightProject();
  p.doc(root, "requirements.md");
  p.at(root, "requirements");
  fs.rmSync(path.join(root, ".ai-dev/templates/requirements.md"));
  passes(root, ["advance"]);
  assert.equal(p.feature(root).phase, "spec");
  assert.deepEqual(p.feature(root).approved, [], "要件定義は、仕様の承認まで凍結しない");
});

test("STA-30 advance: 実装は、記録があり、すべて終わっているときだけレビューへ進む", () => {
  const root = p.lightProject();
  p.at(root, "implement");
  refused(root, ["advance"], /記録なし/);
  p.edit(root, (f) => (f.tdd = { "001-T-01": p.DONE, "001-T-02": { step: "green", history: [] } }));
  refused(root, ["advance"], /終わっていないタスクがあります: 001-T-02/);
  p.edit(root, (f) => (f.tdd["001-T-02"] = p.DONE));
  passes(root, ["advance"]);
  assert.equal(p.feature(root).phase, "review");
});

test("STA-31・32 advance: レビューは別の AI の合格が要る。低リスクなら承認なしで受け入れへ進む", () => {
  const root = p.inReview();
  checked(root);
  refused(root, ["advance"], /別の AI のレビューがありません/);
  h.aiReview(root, "不合格");
  refused(root, ["advance"], /合格していません/);
  h.aiReview(root);
  passes(root, ["advance"], /人の承認なしで進めました/);
  assert.equal(p.feature(root).phase, "acceptance");
  assert.ok(p.feature(root).approved.includes("review"));
});

test("STA-33 advance: 高リスクの差分があるレビューは、人の承認を求めて止まる", () => {
  const root = p.inReview(["src/a.js", "src/auth.js"]);
  checked(root);
  h.aiReview(root);
  refused(root, ["advance"], /高リスクなので、人の承認が必要です[\s\S]*src\/auth\.js/);
});

// ---------------------------------------------------------------------------
// risk

test("STA-34・35 risk: 理由つきで上げられ、あとも残る。理由なし・下げる指定は断る", () => {
  const root = p.inReview();
  refused(root, ["risk", "high"], /--reason/);
  refused(root, ["risk", "high", "--reason"], /--reason/);
  refused(root, ["risk", "low"], /上げることだけ/);
  passes(root, ["risk", "high", "--reason", "影響が大きい"], /リスク: 高[\s\S]*影響が大きい/);
  passes(root, ["risk"], /リスク: 高[\s\S]*影響が大きい/);
  refused(root, ["risk", "low"], /上げることだけ/);
});

test("STA-36 risk: 計画の工程では plan.md、レビューの工程では差分から決める", () => {
  const root = p.inReview();
  const plan = (file) => p.doc(root, "plan.md", { files: `| ファイル | 何をするか | 対象SPEC |\n| --- | --- | --- |\n| ${file} | 直す | 001-SPEC-01 |` });
  plan("src/auth.js");
  assert.equal(passes(root, ["risk"]).out.trim(), "[ai-dev] リスク: 低", "レビューでは、差分（src/a.js）だけを見る");
  p.at(root, "plan");
  passes(root, ["risk"], /リスク: 高[\s\S]*src\/auth\.js/);
  plan("src/label.js");
  assert.equal(passes(root, ["risk"]).out.trim(), "[ai-dev] リスク: 低");
});

// ---------------------------------------------------------------------------
// fix

test("STA-37・38 fix: レビューの作業中でない・直す問題がないときは断る", () => {
  const root = p.inReview();
  checked(root);
  h.aiReview(root);
  finding(root, "解決済み");
  refused(root, ["fix"], /直す問題.*がありません/);
  p.at(root, "review", { status: "paused" });
  refused(root, ["fix"], /レビューの工程でだけ/);
  p.at(root, "implement");
  refused(root, ["fix"], /レビューの工程でだけ/);
});

test("STA-39 fix: blocker・判定の不合格・機械チェックの不合格の、どれか 1 つで実装に戻る", () => {
  for (const [name, problem] of [
    ["blocker", (root) => finding(root, "未解決")],
    ["判定", (root) => h.aiReview(root, "不合格")],
    ["機械チェック", (root) => checked(root, false)],
  ]) {
    const root = p.inReview();
    checked(root);
    problem(root);
    passes(root, ["fix"], /1\/3回目/);
    const f = p.feature(root);
    assert.equal(f.phase, "implement", name);
    assert.equal(f.review_check, undefined, name);
    assert.equal(f.approved.includes("implement"), false, name);
  }
});

test("STA-40 fix: 3 回目までは戻れ、4 回目は断って人に聞くよう伝える（E-19〜E-21）", () => {
  const root = p.inReview();
  finding(root, "未解決");
  for (const n of [1, 2, 3]) {
    passes(root, ["fix"], new RegExp(`${n}/3回目`));
    assert.equal(p.feature(root).phase, "implement");
    passes(root, ["advance"]);
    passes(root, ["start"]);
  }
  refused(root, ["fix"], /3回直しても合格しません.*人に聞いて/);
  assert.equal(p.feature(root).phase, "review");
});

// ---------------------------------------------------------------------------
// カバレッジの境目

test("K-07〜K-10 カバレッジ: 基準ちょうどは合格、0.1 でも足りなければ不合格", () => {
  const root = p.inReview();
  const cfg = path.join(root, ".ai-dev/config.json");
  const config = JSON.parse(fs.readFileSync(cfg, "utf8"));
  for (const [pct, min, ok] of [
    ["79", 80, false],
    ["79.9", 80, false],
    ["80", 80, true],
    ["80.1", 80, true],
    ["100", 80, true],
    ["0", 80, false],
    ["0", 0, true],
  ]) {
    fs.writeFileSync(cfg, JSON.stringify({ ...config, coverage_min: min, coverage_command: `node -e "console.log('All files | ${pct} |')"` }));
    p.commitAll(root, "基準");
    const r = h.node(root, "review.js", ["check"]);
    const label = `${pct}%（基準 ${min}%）`;
    assert.equal(r.code, ok ? 0 : 1, `${label}: ${r.out}${r.err}`);
    assert.ok(r.out.includes(ok ? `カバレッジ: ${pct}% （基準 ${min}%）` : `カバレッジが足りません: ${pct}% （基準 ${min}%）`), `${label}: ${r.out}`);
    assert.equal(p.feature(root).review_check.ok, ok, label);
  }
});
