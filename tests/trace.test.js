// トレーサビリティの判定（漏れ・リンク切れ・重複・孤立・タグの引き継ぎ・循環）のテスト。
const test = require("node:test");
const assert = require("node:assert");
const { analyze } = require("../scripts/lib/trace");

const block = (name, header, rows) =>
  `<!-- EDIT:${name} -->\n| ${header.join(" | ")} |\n| ${header.map(() => "---").join(" | ")} |\n${rows.map((r) => `| ${r.join(" | ")} |`).join("\n")}\n<!-- /EDIT:${name} -->\n`;

function docs({ reqs, acs, specs, files, tasks }) {
  const d = {
    "requirements.md":
      block("functional", ["ID", "要件（EARS記法）", "対応US", "優先度", "出どころ"], reqs) +
      block("acceptance", ["ID", "対応FR", "種別", "Given", "When", "Then", "出どころ"], acs),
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
