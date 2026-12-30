// トレーサビリティ: REQ → AC・SPEC → タスク のつながりを成果物の表から読み取り、確かめる（6-4、8-6）。
// 重いもの（漏れ・リンク切れ・ID の重複や形の間違い・タスクの循環）は errors、
// 人が判断するもの（孤立・出どころタグの引き継ぎ）は warnings に入れる。
const fs = require("fs");
const path = require("path");
const c = require("./common");
const taskSize = require("./task-size");

// ID を定義する表（成果物のファイル・EDIT の範囲）。この表の1列目が ID の行だけを読む。
const KINDS = {
  REQ: { file: "requirements.md", block: "functional", phase: "requirements", label: "機能要件" },
  AC: { file: "requirements.md", block: "acceptance", phase: "requirements", label: "受け入れ条件" },
  SPEC: { file: "spec.md", block: "behaviors", phase: "spec", label: "振る舞い" },
  T: { file: "tasks.md", block: "tasks", phase: "tasks", label: "タスク" },
  // ui.md の ID は工程で絞らない（phase: null）。ui.md があれば読む。
  DSG: { file: "ui.md", block: "layout", phase: null, label: "画面の部品" },
  UX: { file: "ui.md", block: "usability", phase: null, label: "使い勝手の基準" },
  VC: { file: "ui.md", block: "visual-checks", phase: null, label: "画面確認の項目" },
};
const UI_KINDS = ["DSG", "UX", "VC"];
// ID を定義はしないが、リンク切れを確かめる表。
const REF_BLOCKS = [
  { file: "plan.md", block: "files", phase: "plan", label: "作る・変えるファイルの表" },
  { file: "review.md", block: "findings", phase: "review", label: "指摘の表" },
];

const TRACE_FILES = ["requirements.md", "spec.md", "plan.md", "tasks.md", "review.md", "ui.md"];
const ID_ANY = /\b\d{3}-(?:REQ|AC|SPEC|T|DSG|UX|VC)-\d+(?:-\d+)?\b/g;
const ID_FULL = /^(\d{3})-(REQ|AC|SPEC|T|DSG|UX|VC)-(\d+(?:-\d+)?)$/;
const TAG = /\[(確定|推定|要確認)\]/;
const TAG_RANK = { 要確認: 0, 推定: 1, 確定: 2 };

// 成果物から、EDIT の範囲（名前で指定）の中身を取り出す。ないときは空の文字列。
function editBlock(text, name) {
  const m = text.match(new RegExp(`<!-- EDIT:${name} -->([\\s\\S]*?)<!-- /EDIT:${name} -->`));
  return m ? m[1] : "";
}

// Markdown の表を { headers, rows } にする。区切りの行（---）は飛ばす。
function parseTable(block) {
  const lines = block.split(/\r?\n/).filter((l) => l.trim().startsWith("|"));
  const cells = (l) =>
    l
      .trim()
      .replace(/^\|/, "")
      .replace(/(?<!\\)\|$/, "")
      .split(/(?<!\\)\|/)
      .map((s) => s.trim());
  const rows = lines.map(cells).filter((r) => !r.every((s) => /^:?-{3,}:?$/.test(s) || s === ""));
  if (rows.length === 0) return { headers: [], rows: [] };
  return { headers: rows[0], rows: rows.slice(1) };
}

// tasks.md の本文の表から、タスクの一覧を読み取る。
function parseTasks(text) {
  const { headers, rows } = parseTable(editBlock(text, "tasks"));
  const col = (name) => headers.findIndex((h) => h === name);
  const [iTitle, iAc, iSpec, iTest, iDep] = ["やること", "対象AC", "対象SPEC", "テストのファイル", "先に終わらせるタスク"].map(col);
  const ids = (s, kind) => [...new Set((s || "").match(new RegExp(`\\b\\d{3}-${kind}-\\d+(?:-\\d+)?\\b`, "g")) || [])];
  const tasks = [];
  for (const row of rows) {
    if (!/^\d{3}-T-\d+$/.test(row[0] || "")) continue;
    tasks.push({
      id: row[0],
      title: iTitle >= 0 ? row[iTitle] || "" : "",
      acs: ids(row[iAc], "AC"),
      specs: ids(row[iSpec], "SPEC"),
      deps: ids(row[iDep], "T"),
      testFiles: (iTest >= 0 ? row[iTest] || "" : "")
        .split(/<br\s*\/?>|[,、\s]+/)
        .map((s) => s.replace(/`/g, "").trim())
        .filter((s) => s && s !== "なし" && s !== "-"),
    });
  }
  return tasks;
}

// phase が upTo と同じか、それより前の工程か。
function included(phase, upTo) {
  return c.PHASES.indexOf(phase) <= c.PHASES.indexOf(upTo);
}

// ID の種類（REQ・AC・SPEC など）を返す。形が違えば null。
function kindOf(id) {
  const m = id.match(ID_FULL);
  return m ? m[2] : null;
}

// ID の形が正しいか（AC は NN-NN、ほかは NN）。
function idOk(id) {
  const m = id.match(ID_FULL);
  if (!m) return false;
  return m[2] === "AC" ? /^\d{2,}-\d{2,}$/.test(m[3]) : /^\d{2,}$/.test(m[3]);
}

// docs: { "requirements.md": 本文, ... }、upTo: どの工程の承認の時点として確かめるか、num: 機能の番号。
function analyze(docs, upTo, num) {
  const items = new Map();
  const errors = [];
  const warnings = [];
  const refRows = [];

  for (const [kind, def] of Object.entries(KINDS)) {
    if (docs[def.file] === undefined || (def.phase !== null && !included(def.phase, upTo))) continue;
    const { headers, rows } = parseTable(editBlock(docs[def.file], def.block));
    const tagCol = headers.indexOf("出どころ");
    const prioCol = headers.indexOf("優先度");
    for (const row of rows) {
      const id = row[0];
      if (!id) continue;
      const where = `${def.file} の${def.label}`;
      if (!idOk(id) || kindOf(id) !== kind) {
        errors.push(`ID の形が違います: ${id}（${where}。${kind} は ${example(kind, num)} の形です）`);
        continue;
      }
      if (id.slice(0, 3) !== num) {
        errors.push(`機能の番号が違います: ${id}（${where}。この機能は ${num} です）`);
        continue;
      }
      if (items.has(id)) {
        errors.push(`ID が重なっています: ${id}（${where}）`);
        continue;
      }
      const refs = [...new Set(row.slice(1).join(" ").match(ID_ANY) || [])].filter((r) => r !== id);
      const tagM = tagCol >= 0 ? (row[tagCol] || "").match(TAG) : null;
      items.set(id, { id, kind, refs, tag: tagM ? tagM[1] : null, priority: prioCol >= 0 ? row[prioCol] || "" : "", where });
    }
  }
  for (const rb of REF_BLOCKS) {
    if (!included(rb.phase, upTo) || docs[rb.file] === undefined) continue;
    for (const row of parseTable(editBlock(docs[rb.file], rb.block)).rows) {
      refRows.push({ where: `${rb.file} の${rb.label}`, refs: [...new Set(row.join(" ").match(ID_ANY) || [])] });
    }
  }

  // リンク切れ: 参照している ID が定義されていない。
  // ui.md の行が REQ・AC・SPEC を参照していて、まだ定義がないときは、spec の承認の前なら警告（対応づけは後になる）。
  const afterSpec = c.PHASES.indexOf(upTo) > c.PHASES.indexOf("spec");
  for (const it of items.values()) {
    for (const r of it.refs) {
      if (items.has(r)) continue;
      if (r.slice(0, 3) !== num) continue; // 他の機能の ID（例: 修正の機能が元の機能の DSG・AC を参照する）は、この機能のリンクではないので確かめない
      const msg = `リンク切れ: ${it.id} が参照している ${r} がありません`;
      const soft = UI_KINDS.includes(it.kind) && ["REQ", "AC", "SPEC"].includes(kindOf(r)) && !afterSpec;
      (soft ? warnings : errors).push(msg);
    }
  }
  for (const rr of refRows) {
    for (const r of rr.refs) if (!items.has(r) && r.slice(0, 3) === num) errors.push(`リンク切れ: ${rr.where} が参照している ${r} がありません`);
  }

  // タスクが多すぎる（タスク分けの工程でだけ知らせる。承認のあとは変えられないため）。
  if (upTo === "tasks" && docs["tasks.md"] !== undefined) {
    const w = taskSize.warning(parseTasks(docs["tasks.md"]));
    if (w) warnings.push(w);
  }

  const all = (kind) => [...items.values()].filter((it) => it.kind === kind);
  const referrers = (id, kind) => all(kind).filter((it) => it.refs.includes(id));
  const active = (req) => !/won'?t/i.test(req.priority);
  const has = (kind) => docs[KINDS[kind].file] !== undefined && (KINDS[kind].phase === null || included(KINDS[kind].phase, upTo));

  // 漏れ（止める）と孤立（警告）。
  if (has("AC")) {
    for (const req of all("REQ").filter(active)) if (referrers(req.id, "AC").length === 0) errors.push(`漏れ: ${req.id} に受け入れ条件（AC）がありません`);
    for (const ac of all("AC")) if (!ac.refs.some((r) => kindOf(r) === "REQ")) warnings.push(`孤立: ${ac.id} はどの REQ にもつながっていません`);
  }
  if (has("SPEC")) {
    for (const req of all("REQ").filter(active)) if (referrers(req.id, "SPEC").length === 0) errors.push(`漏れ: ${req.id} を満たす振る舞い（SPEC）がありません`);
    for (const sp of all("SPEC")) if (!sp.refs.some((r) => kindOf(r) === "REQ")) warnings.push(`孤立: ${sp.id} はどの REQ にもつながっていません`);
  }
  if (has("T")) {
    for (const ac of all("AC")) if (referrers(ac.id, "T").length === 0) errors.push(`漏れ: ${ac.id} を扱うタスクがありません`);
    for (const sp of all("SPEC")) if (referrers(sp.id, "T").length === 0) errors.push(`漏れ: ${sp.id} を扱うタスクがありません`);
    for (const t of all("T")) if (!t.refs.some((r) => ["AC", "SPEC"].includes(kindOf(r)))) warnings.push(`孤立: ${t.id} はどの AC・SPEC にもつながっていません`);
    const cycle = findCycle(all("T"));
    if (cycle) errors.push(`タスクの順番が循環しています: ${cycle.join(" → ")}`);
  }

  // ui.md: 確かめる VC がない DSG・UX、SPEC につながっていない DSG（plan 以降）は警告。
  if (has("VC")) {
    for (const kind of ["DSG", "UX"]) {
      for (const it of all(kind)) if (referrers(it.id, "VC").length === 0) warnings.push(`孤立: ${it.id} を確かめる画面確認の項目（VC）がありません`);
    }
    if (c.PHASES.indexOf(upTo) >= c.PHASES.indexOf("plan")) {
      for (const d of all("DSG")) {
        if (!d.refs.some((r) => kindOf(r) === "SPEC") && referrers(d.id, "SPEC").length === 0) warnings.push(`孤立: ${d.id} はどの SPEC にもつながっていません`);
      }
    }
  }

  // 出どころタグの引き継ぎ: 元の REQ より強いタグ（例: 元が [推定] なのに [確定]）は警告。
  for (const it of items.values()) {
    if (!it.tag) continue;
    for (const r of it.refs) {
      const parent = items.get(r);
      if (!parent || parent.kind !== "REQ" || it.kind === "REQ" || !parent.tag) continue;
      if (TAG_RANK[it.tag] > TAG_RANK[parent.tag]) warnings.push(`タグの引き継ぎ: ${it.id} は [${it.tag}] ですが、元の ${parent.id} は [${parent.tag}] です`);
    }
  }

  return { errors: [...new Set(errors)], warnings: [...new Set(warnings)], items };
}

// ID の種類ごとの、正しい形の例を返す。
function example(kind, num) {
  return kind === "AC" ? `${num}-AC-01-01` : `${num}-${kind}-01`;
}

// タスクが「先に終わらせるタスク」として参照し合う順番に、循環がないかを見る。
function findCycle(tasks) {
  const deps = new Map(tasks.map((t) => [t.id, t.refs.filter((r) => kindOf(r) === "T")]));
  const state = new Map();
  const stack = [];
  const visit = (id) => {
    if (state.get(id) === 2) return null;
    if (state.get(id) === 1) return [...stack.slice(stack.indexOf(id)), id];
    state.set(id, 1);
    stack.push(id);
    for (const d of deps.get(id) || []) {
      const found = deps.has(d) ? visit(d) : null;
      if (found) return found;
    }
    stack.pop();
    state.set(id, 2);
    return null;
  };
  for (const t of tasks) {
    const found = visit(t.id);
    if (found) return found;
  }
  return null;
}

// 工程が要件定義より前なら、確かめるものがないので null。
function traceFeature(root, featureId, phase) {
  if (c.PHASES.indexOf(phase) < c.PHASES.indexOf("requirements")) return null;
  const docs = {};
  for (const f of TRACE_FILES) {
    const p = path.join(root, "specs", featureId, c.featureFile(root, featureId, f));
    if (fs.existsSync(p)) docs[f] = fs.readFileSync(p, "utf8");
  }
  const r = analyze(docs, phase, c.featureNumber(featureId));
  // 改名前の機能（design.md）では、実際のファイル名で知らせる。
  const uiName = c.featureFile(root, featureId, "ui.md");
  if (uiName !== "ui.md") {
    const fix = (xs) => xs.map((x) => x.split("ui.md").join(uiName));
    r.errors = fix(r.errors);
    r.warnings = fix(r.warnings);
  }
  return r;
}

// トレースの結果から trace.md の中身（REQ → AC・SPEC → タスクの表、画面、問題、警告）を作る。
function renderTraceMd(featureId, phase, result) {
  const list = (ids) => ids.join("<br>") || "—";
  const all = (kind) => [...result.items.values()].filter((it) => it.kind === kind);
  const lines = [
    "<!-- ai-dev が成果物から自動で作るファイルです。編集しないでください。 -->",
    `# トレース：${featureId}`,
    "",
    `${c.PHASE_LABELS[phase]}の承認の時点で、成果物の表から読み取ったつながりです。`,
    "",
    "| REQ | 優先度 | 受け入れ条件（AC） | 振る舞い（SPEC） | タスク |",
    "| --- | --- | --- | --- | --- |",
  ];
  for (const req of all("REQ")) {
    const acs = all("AC").filter((it) => it.refs.includes(req.id)).map((it) => it.id);
    const specs = all("SPEC").filter((it) => it.refs.includes(req.id)).map((it) => it.id);
    const tasks = all("T").filter((t) => t.refs.some((r) => acs.includes(r) || specs.includes(r))).map((t) => t.id);
    lines.push(`| ${req.id} | ${req.priority || "—"} | ${list(acs)} | ${list(specs)} | ${list(tasks)} |`);
  }
  const dsgs = all("DSG");
  if (dsgs.length) {
    lines.push("", "## 画面（ui）", "", "| DSG | 対象SPEC | 確かめる VC |", "| --- | --- | --- |");
    for (const d of dsgs) {
      const sp = d.refs.filter((r) => kindOf(r) === "SPEC");
      const vcs = all("VC").filter((v) => v.refs.includes(d.id)).map((v) => v.id);
      lines.push(`| ${d.id} | ${list(sp)} | ${list(vcs)} |`);
    }
  }
  lines.push("", "## 問題（承認を止めるもの）", "", ...(result.errors.length ? result.errors.map((e) => `- ${e}`) : ["なし"]));
  lines.push("", "## 警告（人が判断するもの）", "", ...(result.warnings.length ? result.warnings.map((w) => `- ${w}`) : ["なし"]));
  return lines.join("\n") + "\n";
}

// trace.md を書き、その場所を返す。
function writeTraceMd(root, featureId, phase, result) {
  const dest = path.join(root, "specs", featureId, "trace.md");
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, renderTraceMd(featureId, phase, result));
  return dest;
}

module.exports = { parseTasks, analyze, parseTable, editBlock, traceFeature, renderTraceMd, writeTraceMd };
