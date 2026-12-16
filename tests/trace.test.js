// トレーサビリティの判定（漏れ・リンク切れ・重複・孤立・タグの引き継ぎ・循環）のテスト。
const test = require("node:test");
const assert = require("node:assert");
const { analyze } = require("../scripts/lib/trace");

// EDIT の範囲に、見出しと行を持つ表を作る。
const block = (name, header, rows) =>
  `<!-- EDIT:${name} -->\n| ${header.join(" | ")} |\n| ${header.map(() => "---").join(" | ")} |\n${rows.map((r) => `| ${r.join(" | ")} |`).join("\n")}\n<!-- /EDIT:${name} -->\n`;

// 要件定義・spec・plan・tasks の成果物を、指定した表の行から作る。
function docs({ reqs, acs, specs, files, tasks }) {
  const d = {
    "requirements.md":
      block("functional", ["ID", "要件（EARS記法）", "対象US", "優先度", "出どころ"], reqs) +
      block("acceptance", ["ID", "対象REQ", "種別", "Given", "When", "Then", "出どころ"], acs),
  };
  if (specs) d["spec.md"] = block("behaviors", ["ID", "対象REQ", "きっかけ・入力", "振る舞い・出力", "うまくいかないとき", "出どころ"], specs);
  if (files) d["plan.md"] = block("files", ["ファイル", "何をするか", "対象SPEC"], files);
  if (tasks) d["tasks.md"] = block("tasks", ["ID", "やること", "対象AC", "対象SPEC", "テストのファイル", "先に終わらせるタスク"], tasks);
  return d;
}

const REQS = [
  ["001-REQ-01", "表示する", "US-01", "Must", "[確定]"],
  ["001-REQ-02", "あとで", "US-01", "Won't", "[推定]"],
];
const ACS = [["001-AC-01-01", "001-REQ-01", "正常系", "", "", "", "[確定]"]];
const SPECS = [["001-SPEC-01", "001-REQ-01", "開く", "Hello", "—", "[確定]"]];
const TASKS = [["001-T-01", "表示", "001-AC-01-01", "001-SPEC-01", "tests/a.test.js", "なし"]];

test("つながりがそろっていれば、問題も警告もない", () => {
  const r = analyze(docs({ reqs: REQS, acs: ACS, specs: SPECS, files: [["index.html", "作る", "001-SPEC-01"]], tasks: TASKS }), "tasks", "001");
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
});

test("要件定義の時点: Must の REQ に AC がなければ漏れ（Won't は数えない）", () => {
  const r = analyze(docs({ reqs: REQS, acs: [] }), "requirements", "001");
  assert.deepEqual(r.errors, ["漏れ: 001-REQ-01 に受け入れ条件（AC）がありません"]);
});

test("要件定義の時点では、まだない spec を求めない", () => {
  assert.deepEqual(analyze(docs({ reqs: REQS, acs: ACS }), "requirements", "001").errors, []);
});

test("spec の時点: REQ を満たす SPEC がなければ漏れ、REQ のない SPEC は孤立（警告）", () => {
  const r = analyze(docs({ reqs: REQS, acs: ACS, specs: [["001-SPEC-01", "—", "", "", "", "[確定]"]] }), "spec", "001");
  assert.deepEqual(r.errors, ["漏れ: 001-REQ-01 を満たす振る舞い（SPEC）がありません"]);
  assert.deepEqual(r.warnings, ["孤立: 001-SPEC-01 はどの REQ にもつながっていません"]);
});

test("リンク切れ: ない ID を参照している（plan のファイルの表も見る）", () => {
  const r = analyze(docs({ reqs: REQS, acs: [["001-AC-01-01", "001-REQ-09", "正常系", "", "", "", ""]], specs: SPECS, files: [["a.js", "作る", "001-SPEC-07"]] }), "plan", "001");
  assert.ok(r.errors.includes("リンク切れ: 001-AC-01-01 が参照している 001-REQ-09 がありません"));
  assert.ok(r.errors.includes("リンク切れ: plan.md の作る・変えるファイルの表 が参照している 001-SPEC-07 がありません"));
});

test("ID の重複・形の間違い・機能の番号の違いは止める", () => {
  const r = analyze(
    docs({ reqs: [...REQS, ["001-REQ-01", "二重", "", "Must", ""], ["002-REQ-03", "", "", "Must", ""]], acs: [...ACS, ["AC-01-02", "001-REQ-01", "", "", "", "", ""]] }),
    "requirements",
    "001",
  );
  assert.ok(r.errors.some((e) => e.startsWith("ID が重なっています: 001-REQ-01")));
  assert.ok(r.errors.some((e) => e.startsWith("機能の番号が違います: 002-REQ-03")));
  assert.ok(r.errors.some((e) => e.startsWith("ID の形が違います: AC-01-02")));
});

test("tasks の時点: タスクのない AC・SPEC は漏れ、AC・SPEC のないタスクは孤立", () => {
  const r = analyze(docs({ reqs: REQS, acs: ACS, specs: SPECS, tasks: [["001-T-01", "準備", "—", "—", "", "なし"]] }), "tasks", "001");
  assert.ok(r.errors.includes("漏れ: 001-AC-01-01 を扱うタスクがありません"));
  assert.ok(r.errors.includes("漏れ: 001-SPEC-01 を扱うタスクがありません"));
  assert.deepEqual(r.warnings, ["孤立: 001-T-01 はどの AC・SPEC にもつながっていません"]);
});

test("タスクの順番の循環は止める", () => {
  const tasks = [
    ["001-T-01", "a", "001-AC-01-01", "001-SPEC-01", "", "001-T-02"],
    ["001-T-02", "b", "001-AC-01-01", "", "", "001-T-01"],
  ];
  const r = analyze(docs({ reqs: REQS, acs: ACS, specs: SPECS, tasks }), "tasks", "001");
  assert.ok(r.errors.some((e) => e.startsWith("タスクの順番が循環しています")));
});

test("タグの引き継ぎ: 元の REQ より強いタグは警告", () => {
  const reqs = [["001-REQ-01", "表示する", "US-01", "Must", "[推定]"]];
  const r = analyze(docs({ reqs, acs: ACS }), "requirements", "001");
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, ["タグの引き継ぎ: 001-AC-01-01 は [確定] ですが、元の 001-REQ-01 は [推定] です"]);
});

// ---- ui.md（DSG・UX・VC） ----
const dblock = (layout, usability, visual) =>
  block("layout", ["ID", "部品", "対象SPEC", "配置・サイズ", "出どころ"], layout) +
  block("usability", ["ID", "基準", "測り方", "出どころ"], usability) +
  block("visual-checks", ["ID", "対象DSG・UX", "画面幅", "確認すること（Then）", "確認方法", "出どころ"], visual);
// 成果物に ui.md を足す。
const withDesign = (d, ...args) => ({ ...d, "ui.md": dblock(...args) });
// 問題のない、基本の成果物を作る。
const BASE = () => docs({ reqs: REQS, acs: ACS, specs: SPECS });
const D_OK = [
  [["001-DSG-01", "表示", "001-SPEC-01", "上", "[確定]"]],
  [["001-UX-01", "キー 48px", "計測", "[推定]"]],
  [["001-VC-01", "001-DSG-01<br>001-UX-01", "360px", "表示が見える", "スクリーンショット", "[推定]"]],
];

test("ui: DSG・UX・VC のつながりがそろっていれば、問題も警告もない", () => {
  const r = analyze(withDesign(BASE(), ...D_OK), "spec", "001");
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
});

test("ui: ID の形・機能の番号・重複は止める", () => {
  const r = analyze(withDesign(BASE(), [["001-DSG-1", "a", "", "", ""], ["002-DSG-01", "b", "", "", ""], ["001-DSG-02", "c", "", "", ""], ["001-DSG-02", "d", "", "", ""]], [], []), "spec", "001");
  assert.ok(r.errors.some((e) => e.includes("ID の形が違います: 001-DSG-1")));
  assert.ok(r.errors.some((e) => e.includes("機能の番号が違います: 002-DSG-01")));
  assert.ok(r.errors.some((e) => e.includes("ID が重なっています: 001-DSG-02")));
});

test("ui: VC が存在しない DSG を参照していたらリンク切れ（error）", () => {
  const d = [D_OK[0], D_OK[1], [["001-VC-01", "001-DSG-09", "360px", "x", "スクリーンショット", "[推定]"]]];
  const r = analyze(withDesign(BASE(), ...d), "spec", "001");
  assert.ok(r.errors.some((e) => e.includes("001-VC-01 が参照している 001-DSG-09 がありません")));
});

test("ui: 未定義の SPEC への参照は、spec の承認前なら警告・承認後なら error", () => {
  const d = [[["001-DSG-01", "表示", "001-SPEC-77", "上", "[確定]"]], D_OK[1], D_OK[2]];
  const before = analyze(withDesign(BASE(), ...d), "requirements", "001");
  assert.ok(before.warnings.some((w) => w.includes("001-SPEC-77")));
  assert.ok(!before.errors.some((e) => e.includes("001-SPEC-77")));
  const after = analyze(withDesign(BASE(), ...d), "plan", "001");
  assert.ok(after.errors.some((e) => e.includes("001-SPEC-77")));
});

test("ui: VC のない DSG・UX は警告（孤立）、plan 以降で SPEC につながらない DSG も警告", () => {
  const d = [
    [["001-DSG-01", "表示", "", "上", "[確定]"], ["001-DSG-02", "キー", "001-SPEC-01", "下", "[確定]"]],
    D_OK[1],
    [["001-VC-01", "001-DSG-01", "360px", "x", "スクリーンショット", "[推定]"]],
  ];
  const r = analyze(withDesign(BASE(), ...d), "plan", "001");
  assert.ok(r.warnings.some((w) => w.includes("001-DSG-02 を確かめる画面確認の項目")));
  assert.ok(r.warnings.some((w) => w.includes("001-UX-01 を確かめる画面確認の項目")));
  assert.ok(r.warnings.some((w) => w.includes("001-DSG-01 はどの SPEC にもつながっていません")));
  assert.ok(!r.warnings.some((w) => w.includes("001-DSG-02 はどの SPEC")));
});

test("他の機能の ID を参照しても、リンク切れにならない（修正の機能が元の機能の AC を参照できる）。この機能の ID の取り違えは止まる", () => {
  const other = [["001-AC-01-01", "001-REQ-01", "正常系", "", "", "003-DSG-03 の 2 列に従う", "[確定]"]];
  const ok = analyze(docs({ reqs: REQS, acs: other }), "requirements", "001");
  assert.deepEqual(ok.errors, [], ok.errors.join("\n"));
  const bad = [["001-AC-01-01", "001-REQ-01", "正常系", "", "", "001-DSG-03 に従う", "[確定]"]];
  assert.ok(analyze(docs({ reqs: REQS, acs: bad }), "requirements", "001").errors.some((e) => /リンク切れ.*001-DSG-03/.test(e)));
});
