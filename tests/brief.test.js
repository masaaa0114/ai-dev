// タスクの資料（実装の AI が読む量を減らす抜き出し）と、タスクの数の目安の警告のテスト。漏れ・取り違え・黙った省略がないことを確かめる。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const h = require("./helpers");
const light = require("./light-project");
const brief = require("../scripts/lib/brief");
const taskSize = require("../scripts/lib/task-size");
const trace = require("../scripts/lib/trace");

const { ID } = light;
const row = (...cells) => `| ${cells.join(" | ")} |`;

// 文書のそろったプロジェクトを作り、T-01 の資料を返す。change で文書やタスクを変えられる。
function sample({ title = "計算する（`calc.js`）。plan §1.2 のとおり", acs = ["001-AC-01-01"], specs = ["001-SPEC-02"], extra = "", amend = "" } = {}) {
  const root = light.lightProject();
  light.doc(root, "requirements.md", {
    functional: [row("ID", "要件（EARS記法）", "対象US", "優先度", "出どころ"), row("---", "---", "---", "---", "---"), row("001-REQ-01", "要件いち", "US-01", "Must", "[確定]"), row("001-REQ-02", "要件に", "US-01", "Must", "[確定]")].join("\n"),
    acceptance: [row("ID", "対象REQ", "Then"), row("---", "---", "---"), row("001-AC-01-01", "001-REQ-01", "条件いち"), row("001-AC-01-011", "001-REQ-02", "似た番号"), row("001-AC-02-01", "001-REQ-02", "条件に")].join("\n"),
    "decision-log": "001-AC-01-01 の経緯",
  });
  light.doc(root, "spec.md", {
    behaviors: [row("ID", "対象REQ", "振る舞い"), row("---", "---", "---"), row("001-SPEC-01", "001-REQ-02", "別の仕様"), row("001-SPEC-02", "001-REQ-01", "仕様に。001-SPEC-01 を使う")].join("\n"),
    interface: "### 表示の形\n表示の中身\n### 別の形\n別の中身",
  });
  light.doc(root, "plan.md", {
    approach: `### 1.1 比べ方\n無関係の方針\n### 1.2 丸め方\n丸めの決まり${extra}`,
    interfaces: [row("名前", "使うタスク・SPEC"), row("---", "---"), row("range", "001-SPEC-01〜001-SPEC-03"), row("other", "001-SPEC-03〜001-SPEC-05")].join("\n"),
    files: [row("ファイル", "何をするか"), row("---", "---"), row("`src/calc.js`", "計算のファイル"), row("`src/recalc.js`", "ほかのファイル")].join("\n"),
  });
  if (amend) light.write(root, `specs/${ID}/amendments.md`, `# 凍結後の補足\n\n${row("日付", "対象", "補足", "理由")}\n${row("---", "---", "---", "---")}\n${amend}\n`);
  const task = { id: "001-T-01", title, acs, specs, deps: [], testFiles: ["tests/calc.test.js"] };
  return { root, task, text: brief.build(root, ID, task) };
}

test("資料: 対象の要件・AC・仕様・計画の行と名指しの章を載せ、無関係の行は載せない", () => {
  const { text } = sample();
  const [body, index] = text.split("## 目次");
  for (const s of ["要件いち", "条件いち", "仕様に", "丸めの決まり", "| range |", "計算のファイル"]) assert.ok(body.includes(s), s);
  for (const s of ["要件に ", "条件に", "似た番号", "別の仕様", "無関係の方針", "| other |", "ほかのファイル", "の経緯"]) assert.ok(!body.includes(s), s);
  assert.match(index, /spec\.md \d+行: 上の行が参照している 001-SPEC-01/);
});

test("資料: 目次の行番号は、実際の文書の行と合う", () => {
  const { root, text } = sample();
  const rows = [...text.split("## 目次")[1].matchAll(/^(\S+\.md) (\d+)-(\d+)行: (.*)$/gm)];
  assert.ok(rows.length > 10);
  for (const [, file, from, to, heading] of rows) {
    const lines = h.read(root, `specs/${ID}/${file}`).split("\n");
    assert.match(lines[from - 1], /^#{2,6} /);
    assert.ok(lines[from - 1].endsWith(heading), heading);
    assert.ok(Number(to) >= Number(from) && Number(to) <= lines.length, `${file} ${from}-${to}`);
  }
});

test("資料: spec §3「見出し」は、その見出しの章だけを載せる", () => {
  const { text } = sample({ title: "表示する。spec §3「表示の形」" });
  assert.match(text, /表示の中身/);
  assert.doesNotMatch(text, /別の中身/);
});

test("資料: 対象の補足は必ず載せ、ほかの補足は目次に出す", () => {
  const { text } = sample({ amend: [row("2026-12-01", "001-SPEC-02", "直した決まり", "理由"), row("2026-12-02", "001-REQ-01", "要件への補足", "理由"), row("2026-12-03", "001-SPEC-01", "別の補足", "理由")].join("\n") });
  assert.match(text, /直した決まり/);
  assert.match(text, /要件への補足/);
  assert.doesNotMatch(text, /別の補足/);
  assert.match(text, /amendments\.md \d+行: 001-SPEC-01 の補足/);
});

test("資料: 長すぎる章は黙って省かず、読む行を案内する。定義のない ID も知らせる", () => {
  const { text } = sample({ extra: "あ".repeat(brief.MAX), specs: ["001-SPEC-02", "001-SPEC-99"] });
  assert.match(text, /始める前に読んでください: plan\.md の \d+-\d+行/);
  assert.ok(text.length < brief.MAX);
  assert.match(text, /仕様に/);
  assert.match(text, /定義が見つからない ID があります: 001-SPEC-99/);
});

test("資料: 修正タスクは指摘と防ぐ仕組みを、ほかの機能の AC はその機能の文書から載せる", () => {
  const { root, task } = sample();
  light.doc(root, "review.md", { findings: [row("ID", "重大度", "指摘"), row("---", "---", "---"), row("001-R-01", "major", "直す指摘"), row("001-R-02", "minor", "別の指摘")].join("\n") });
  light.write(root, "specs/009-old/requirements.md", `## 8. 受け入れ条件\n<!-- EDIT:acceptance -->\n${row("ID", "Then")}\n${row("---", "---")}\n${row("009-AC-01-01", "元の機能の条件")}\n<!-- /EDIT:acceptance -->\n`);
  const text = brief.build(root, ID, { ...task, id: "001-F-01", acs: ["009-AC-01-01"] }, { finding: "001-R-01", prevent: "境界のテスト" });
  assert.match(text, /直す指摘/);
  assert.match(text, /境界のテスト/);
  assert.match(text, /元の機能の条件/);
  assert.doesNotMatch(text, /別の指摘/);
});

test("tdd.js: start と brief で資料が出る。ない ID は断る", () => {
  const root = h.projectInImplement();
  const start = h.node(root, "tdd.js", ["start", "001-T-01"]);
  assert.equal(start.code, 0, start.err);
  assert.match(start.out, /# タスクの資料: 001-T-01/);
  assert.match(start.out, /001-AC-01-01/);
  assert.match(h.node(root, "tdd.js", ["brief"]).out, /# タスクの資料: 001-T-01/);
  assert.match(h.node(root, "tdd.js", ["brief", "001-T-02"]).out, /# タスクの資料: 001-T-02/);
  assert.equal(h.node(root, "tdd.js", ["brief", "001-T-99"]).code, 1);
});

// n 個のタスクを一列に並べる。files は順に使うテストのファイル。
const chain = (n, files = ["a"], acs = 1) =>
  Array.from({ length: n }, (_, i) => ({ id: `001-T-${String(i + 1).padStart(2, "0")}`, deps: i ? [`001-T-${String(i).padStart(2, "0")}`] : [], testFiles: files[i % files.length] ? [files[i % files.length]] : [], acs: Array.from({ length: acs }, (_, k) => `001-AC-${i}-${k}`), specs: [] }));

test("タスクの数: 20個までは何も言わず、21個から候補を出す", () => {
  assert.equal(taskSize.warning(chain(20)), null);
  assert.match(taskSize.warning(chain(21)), /タスクが21個.*まとめると3個.*001-T-01＋001-T-02/);
  assert.match(taskSize.warning(chain(21, ["a", "b"])), /並べ方の理由/);
});

test("まとめる候補: 大きすぎる組、テストのファイルのない組、循環する組は出さない", () => {
  assert.deepEqual(taskSize.mergeGroups(chain(3, ["a"], 6)), []);
  assert.deepEqual(taskSize.mergeGroups(chain(3, [""])), []);
  // T-03 は T-01 と T-02（別のファイル）を待つ。T-01 と T-03 をまとめると、T-02 と互いに待つことになる。
  const [a, b, c] = chain(3, ["x", "y", "x"]);
  c.deps = [a.id, b.id];
  assert.deepEqual(taskSize.mergeGroups([a, b, c]), []);
  b.deps = [];
  assert.deepEqual(taskSize.mergeGroups([a, b, c]), [[a.id, c.id]]);
});

test("trace: タスクの数の警告は、タスク分けの工程でだけ出す（問題にはしない）", () => {
  const rows = chain(21).map((t) => row(t.id, "する", "", "", "tests/a.test.js", t.deps[0] || "なし"));
  const text = `<!-- EDIT:tasks -->\n${row("ID", "やること", "対象AC", "対象SPEC", "テストのファイル", "先に終わらせるタスク")}\n${row("---", "---", "---", "---", "---", "---")}\n${rows.join("\n")}\n<!-- /EDIT:tasks -->`;
  const run = (upTo) => trace.analyze({ "tasks.md": text }, upTo, "001");
  assert.ok(run("tasks").warnings.some((w) => /タスクが21個/.test(w)));
  assert.ok(!run("tasks").errors.some((w) => /タスクが21個/.test(w)));
  assert.ok(!run("implement").warnings.some((w) => /タスクが21個/.test(w)));
});
