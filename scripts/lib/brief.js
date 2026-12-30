// 実装の AI に渡す「タスクの資料」を作る。承認済みの文書から、そのタスクに関係する行だけを抜き出す。
// 文書を全部読まずに始められるようにするためのもの。抜き出さなかった章は、行番号つきの目次で示す（黙って省かない）。
const fs = require("fs");
const path = require("path");
const c = require("./common");
const trace = require("./trace");

// 資料の長さの目安（文字数）。超えるときは、後ろの節を行番号の案内に置きかえる（受け入れ条件・仕様・補足は必ず載せる）。
const MAX = 24000;
const FULL_ID = /\b\d{3}-(?:REQ|AC|SPEC)-\d+(?:-\d+)?\b/g;
// 経緯の記録で、作るものを決めていない範囲。
const SKIP_BLOCKS = ["original", "decision-log", "open-questions", "questions", "rejected", "checklist"];

// 文書を読む。なければ null。
function read(dir, name) {
  const file = path.join(dir, name);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
}

// 番号（NNN）の機能のフォルダを返す。なければ null（修正の機能が、元の機能の AC を対象にするとき用）。
function featureDir(root, num) {
  const specs = path.join(root, "specs");
  const name = fs.existsSync(specs) && fs.readdirSync(specs).find((d) => d.startsWith(`${num}-`));
  return name ? path.join(specs, name) : null;
}

// 文書を行に分け、行番号・章の見出し・表の見出し行・省く範囲かどうかを付ける。
function scan(text) {
  const out = [];
  let heading = "";
  let head = null;
  let skip = false;
  let fence = false;
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    const open = line.match(/^<!-- EDIT:(\S+) -->$/);
    if (open) skip = SKIP_BLOCKS.includes(open[1]);
    if (/^<!-- \/EDIT:/.test(line)) skip = false;
    if (/^```/.test(line)) fence = !fence;
    const h = !fence && line.match(/^(#{2,6})\s+(.*)$/);
    if (h) heading = h[2];
    const table = !fence && line.startsWith("|");
    const isHead = table && !head;
    if (isHead) head = line;
    if (!table) head = null;
    out.push({ n: i + 1, line, heading, level: h ? h[1].length : 0, table, isHead, head, skip, fence });
  });
  return out;
}

// 本文に ID があるか。「005-SPEC-19〜005-SPEC-27」「005-SPEC-19〜27」のような範囲の書き方も数える。
function mentions(text, id) {
  if (c.mentionsId(text, id)) return true;
  const m = id.match(/^(.*-)(\d+)$/);
  const prefix = m[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const range = new RegExp(`${prefix}(\\d+)\`?\\s*[〜～~]\\s*\`?(?:${prefix})?(\\d+)(?!\\d|-)`, "g");
  return [...text.matchAll(range)].some((r) => Number(r[1]) <= Number(m[2]) && Number(m[2]) <= Number(r[2]));
}

// 選んだ行を、章と表の見出しを付けた文章にする。
function show(name, picked) {
  const out = [];
  let last = null;
  let head = null;
  for (const l of picked) {
    if (l.heading !== last) out.push(`［${name} ${l.heading}］`);
    if (l.table && (l.head !== head || l.heading !== last)) out.push(l.head);
    out.push(l.table ? l.line : `${l.n}行: ${l.line}`);
    last = l.heading;
    head = l.table ? l.head : null;
  }
  return out.join("\n");
}

// 表の1列目が ids のどれかの行を選ぶ。
function defRows(lines, ids) {
  return lines.filter((l) => l.table && !l.isHead && !l.skip && ids.includes((l.line.split("|")[1] || "").trim()));
}

// ids のどれかか、ファイルの名前 files のどれかに触れている行を選ぶ（表の見出し・図・章の見出し・省く範囲は除く）。
function mentionRows(lines, ids, files = []) {
  const names = files.map((f) => new RegExp(`(?<![\\p{L}\\p{N}_-])${f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}_])`, "u"));
  return lines.filter((l) => l.line && !l.isHead && !l.level && !l.skip && !l.fence && (ids.some((id) => mentions(l.line, id)) || names.some((re) => re.test(l.line))));
}

// 行の番号 i の見出しから始まる章の行を返す（同じか上の段の、次の見出しの前まで）。
function section(lines, i) {
  const next = lines.findIndex((l, j) => j > i && l.level && l.level <= lines[i].level);
  return lines.slice(i, next < 0 ? undefined : next);
}

// 「plan §1.3」「spec §3「区分の理由」」のように名指しされた章を返す。「」の中が下の章の見出しと同じなら、その章だけにする。
function namedSections(lines, name, text) {
  const out = new Map();
  for (const m of text.matchAll(new RegExp(`${name}(?:\\.md)?\\s*(?:の\\s*)?§\\s*(\\d+(?:\\.\\d+)*)(?:\\s*の?「([^」]+)」)?`, "gi"))) {
    const start = lines.findIndex((l) => l.level && l.heading.split(/[\s.]+/).join(".").startsWith(`${m[1]}.`));
    if (start < 0) continue;
    let part = section(lines, start);
    const child = m[2] ? part.findIndex((l, i) => i > 0 && l.level && l.heading === m[2]) : -1;
    if (child > 0) part = section(part, child);
    out.set(part[0].n, { title: part[0].heading, from: part[0].n, to: part[part.length - 1].n, body: part.map((l) => l.line).filter((l) => l && !l.startsWith("<!--")).join("\n") });
  }
  return [...out.values()];
}

// 章の目次（行番号の範囲つき）。経緯の記録だけの章は載せない。
function toc(name, lines) {
  const heads = lines.filter((l) => l.level);
  return heads
    .map((h, i) => ({ h, end: (heads[i + 1] ? heads[i + 1].n : lines.length + 1) - 1 }))
    .filter(({ h, end }) => !lines.slice(h.n - 1, end).some((l) => l.skip))
    .map(({ h, end }) => `${name} ${h.n}-${end}行: ${h.heading}`);
}

// タスクの「やること」とテストの欄に出てくるファイルの名前（フォルダは除く）。
function fileNames(task) {
  const quoted = [...task.title.matchAll(/`([^`\s]+\.[A-Za-z0-9]+)`/g)].map((m) => m[1]);
  return [...new Set([...quoted, ...task.testFiles].map((f) => f.split(/[\\/]/).pop()).filter((f) => f !== "__init__.py"))];
}

// タスクの資料を文章で返す。task は tdd.allTasks の1件、fix は修正タスクの記録（なければ undefined）。
function build(root, featureId, task, fix) {
  const own = path.join(root, "specs", featureId);
  const ownNum = c.featureNumber(featureId);
  const ids = [...new Set([...task.acs, ...task.specs])];
  const nums = [...new Set([ownNum, ...ids.map((id) => id.slice(0, 3))])];
  const must = []; // 必ず載せる節
  const more = []; // 長いときは案内に置きかえる節: { title, body, where }
  const index = [];
  const missing = new Set(ids);

  for (const num of nums) {
    const dir = num === ownNum ? own : featureDir(root, num);
    if (!dir) continue;
    const docs = {};
    for (const f of ["requirements.md", "spec.md", "plan.md", "ui.md", "amendments.md"]) {
      const text = read(dir, f);
      if (text !== null) docs[f] = scan(text);
    }
    const label = (f) => (num === ownNum ? f : `${path.basename(dir)}/${f}`);
    const mine = ids.filter((id) => id.startsWith(`${num}-`));
    const defs = [...defRows(docs["requirements.md"] || [], mine), ...defRows(docs["spec.md"] || [], mine)];
    for (const l of defs) missing.delete(l.line.split("|")[1].trim());
    // 対象の AC・SPEC が満たす要件と、名前の出てくる非機能要件（NFR）も載せる。
    const nfrs = [...new Set(`${num === ownNum ? task.title : ""} ${defs.map((l) => l.line).join(" ")}`.match(/(?:\d{3}-)?NFR-\d+/g) || [])];
    const reqs = [...new Set(defs.flatMap((l) => l.line.match(FULL_ID) || []).filter((id) => /-REQ-/.test(id) && id.startsWith(`${num}-`)))];
    const related = [...mine, ...reqs];
    const direct = num === ownNum ? [...mine, task.id] : mine;

    const add = (list, f, title, rows) => rows.length && list.push({ title: `${title}（${label(f)}）`, body: show(label(f), rows), where: `${label(f)} の ${rows.map((r) => r.n).join("・")}行` });
    add(must, "requirements.md", "要件と受け入れ条件", defRows(docs["requirements.md"] || [], [...related, ...nfrs]));
    add(must, "spec.md", "仕様", defRows(docs["spec.md"] || [], mine));
    const notes = mentionRows(docs["amendments.md"] || [], related);
    add(must, "amendments.md", "承認後の補足。仕様と違うときは、こちらが優先（同じ対象は下の行が新しい）", notes);
    const specIds = new Set(defRows(docs["spec.md"] || [], mine).map((l) => l.n));
    add(more, "spec.md", "仕様のほかの章で、対象に触れているところ", mentionRows(docs["spec.md"] || [], direct).filter((l) => !specIds.has(l.n)));
    add(more, "plan.md", "実装計画で、対象に触れているところ", mentionRows(docs["plan.md"] || [], direct, num === ownNum ? fileNames(task) : []));
    add(more, "ui.md", "UI設計で、対象に触れているところ", mentionRows(docs["ui.md"] || [], related));
    for (const [f, name] of [["plan.md", "plan"], ["spec.md", "spec"]]) {
      if (num !== ownNum || !docs[f]) continue;
      for (const s of namedSections(docs[f], name, task.title)) more.push({ title: `タスクが名指ししている章（${f} ${s.title}）`, body: s.body, where: `${f} の ${s.from}-${s.to}行` });
    }
    // 載せた行が参照している、ほかの仕様・要件・受け入れ条件と、載せなかった補足の場所。
    const refs = [...new Set(defs.flatMap((l) => l.line.match(FULL_ID) || []))].filter((id) => id.startsWith(`${num}-`) && !related.includes(id));
    for (const f of ["requirements.md", "spec.md"]) for (const l of defRows(docs[f] || [], refs)) index.push(`${label(f)} ${l.n}行: 上の行が参照している ${l.line.split("|")[1].trim()}`);
    for (const l of (docs["amendments.md"] || []).filter((x) => x.table && !x.isHead && /^\| \d{4}-/.test(x.line) && !notes.includes(x))) index.push(`${label("amendments.md")} ${l.n}行: ${l.line.split("|")[2].trim()} の補足`);
    for (const f of ["requirements.md", "spec.md", "plan.md", "ui.md"]) if (docs[f]) index.push(...toc(label(f), docs[f]));
  }

  if (fix) {
    const finding = fix.finding ? defRows(scan(read(own, "review.md") || ""), [fix.finding]) : [];
    must.unshift({ title: "修正タスク", body: [`同じ失敗を防ぐ仕組み: ${fix.prevent || "-"}`, finding.length ? show("review.md", finding) : ""].filter(Boolean).join("\n") });
  }
  const order = trace.editBlock(read(own, "tasks.md") || "", "order").trim();
  if (order && !fix) more.push({ title: "タスクの並べ方と、ファイルの分担（tasks.md）", body: order, where: "tasks.md の「並べ方の理由」" });

  const parts = [`# タスクの資料: ${task.id}`, task.title];
  if (missing.size) parts.push(`注意: 定義が見つからない ID があります: ${[...missing].join("・")}。元の文書を確かめてください。`);
  for (const s of must) parts.push(`## ${s.title}\n${s.body}`);
  const tail = `## 目次（上に載せていないところは、必要な行の範囲だけを指定して読む）\n場所: ${path.relative(root, own).replace(/\\/g, "/")}/\n${index.join("\n")}`;
  let size = parts.join("\n\n").length + tail.length;
  for (const s of more) {
    const full = `## ${s.title}\n${s.body}`;
    const fits = size + full.length <= MAX;
    const text = fits ? full : `## ${s.title}\n長いので省きました。始める前に読んでください: ${s.where}`;
    size += text.length;
    parts.push(text);
  }
  return [...parts, tail].join("\n\n");
}

module.exports = { build, fileNames, MAX };
