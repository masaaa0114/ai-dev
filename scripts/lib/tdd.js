// TDD（red → green → refactor）の記録と検証。
// 「テストが失敗した／通った」はスクリプトが実際にテストを動かして判定する（AI の自己申告は信用しない）。
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");
const c = require("./common");
const trace = require("./trace");

const ACTIVE = ["red", "green", "refactor"];
const STEP_LABELS = {
  pending: "未着手",
  red: "red（失敗するテストを書く）",
  green: "green（テストを通す最小のコードを書く）",
  refactor: "refactor（整える）",
  done: "完了",
};

// 製品コード・テストのどちらでもないもの（成果物・設定・状態）。
const IGNORED = [/^\.ai-dev\//, /^specs\//, /^docs\//, /^\.claude\//, /^\.git\//, /^PATH\.md$/];
const TEST_PATTERNS = [
  /(^|\/)(tests?|__tests__)\//i,
  /(^|\/)test_[^/]+$/i,
  /[._-]tests?\.[a-z0-9]+$/i,
  /[._-]spec\.[a-z0-9]+$/i,
  /_test\.[a-z0-9]+$/i,
];

function normRel(p) {
  return p.replace(/\\/g, "/").replace(/^\.\//, "");
}

function isIgnored(rel) {
  return IGNORED.some((re) => re.test(normRel(rel)));
}

// tasks.md の「テストのファイル」に書かれたものも、テストとして扱う。
function isTestFile(rel, extra = []) {
  const r = normRel(rel);
  // conftest.py は共有の補助（fixture）で、tests/ の下にあってもテスト本体ではない。green・refactor で足せるようにする。
  if (/(^|\/)conftest\.py$/i.test(r)) return extra.map(normRel).includes(r);
  return TEST_PATTERNS.some((re) => re.test(r)) || extra.map(normRel).includes(r);
}

// tasks.md の表から、タスクの一覧を読み取る。
function parseTasks(root, featureId) {
  const file = path.join(root, "specs", featureId, "tasks.md");
  if (!fs.existsSync(file)) return [];
  const { headers, rows } = trace.parseTable(trace.editBlock(fs.readFileSync(file, "utf8"), "tasks"));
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

// 実装の工程を始める（または再開する）とき、state の f.tdd を tasks.md に合わせる。
function syncState(root, featureId, f) {
  const tasks = parseTasks(root, featureId);
  f.tdd = f.tdd || {};
  for (const t of tasks) if (!f.tdd[t.id]) f.tdd[t.id] = { step: "pending", history: [] };
  // レビューの指摘を直す修正タスク（F-xx）は tasks.md にないので、残す。
  for (const id of Object.keys(f.tdd)) if (!f.tdd[id].fix && !tasks.some((t) => t.id === id)) delete f.tdd[id];
  return allTasks(root, featureId, f);
}

// tasks.md のタスクと、レビューの指摘を直す修正タスク（state.json の tdd[id].fix）をまとめた一覧。
function allTasks(root, featureId, f) {
  const fixes = Object.keys((f && f.tdd) || {})
    .filter((id) => f.tdd[id].fix)
    .map((id) => ({ id, title: f.tdd[id].fix.title, acs: f.tdd[id].fix.acs, specs: f.tdd[id].fix.specs, deps: [], testFiles: f.tdd[id].fix.testFiles || [], fix: true }));
  return [...parseTasks(root, featureId), ...fixes];
}

function activeTask(f) {
  return Object.keys(f.tdd || {}).find((id) => ACTIVE.includes(f.tdd[id].step)) || null;
}

function remaining(f) {
  return Object.keys(f.tdd || {}).filter((id) => f.tdd[id].step !== "done");
}

// 作業フォルダのファイルを、内容のハッシュで記録する（製品コードとテストを分けて）。
function snapshot(root, extraTests) {
  const g = spawnSync("git", ["ls-files", "-co", "--exclude-standard", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const files = (g.stdout || "").split("\0").filter(Boolean);
  const snap = { src: {}, tests: {} };
  for (const rel of files) {
    if (isIgnored(rel)) continue;
    const abs = path.join(root, rel);
    let hash;
    try {
      const st = fs.statSync(abs);
      if (!st.isFile()) continue;
      // 行末（CRLF/LF）の違いだけでは別物にしない（整形ツールの行末そろえで基準がずれ、red で詰まるのを避ける）
      hash = crypto.createHash("sha256").update(fs.readFileSync(abs, "utf8").replace(/\r\n/g, "\n")).digest("hex");
    } catch {
      continue; // 消されたファイル
    }
    (isTestFile(rel, extraTests) ? snap.tests : snap.src)[normRel(rel)] = hash;
  }
  return snap;
}

// 追加・変更・削除されたファイルの一覧。
function changed(before, after) {
  const out = [];
  for (const k of new Set([...Object.keys(before || {}), ...Object.keys(after || {})])) if ((before || {})[k] !== (after || {})[k]) out.push(k);
  return out.sort();
}

function runCommand(root, cmd) {
  const r = spawnSync(cmd, { cwd: root, shell: true, encoding: "utf8", timeout: 10 * 60 * 1000, maxBuffer: 64 * 1024 * 1024 });
  const text = `${r.stdout || ""}${r.stderr || ""}`.trimEnd();
  const tail = text.split(/\r?\n/).slice(-30).join("\n");
  // コマンドがない（127）・Windows でコマンドが見つからない（9009 / 'is not recognized'）は、テストの失敗ではない。
  const broken = !!r.error || r.status === 127 || r.status === 9009 || /is not recognized as an internal or external command|command not found/i.test(text);
  return { code: r.status, tail, broken, error: r.error ? String(r.error.message) : null };
}

module.exports = {
  ACTIVE,
  STEP_LABELS,
  isIgnored,
  isTestFile,
  parseTasks,
  allTasks,
  syncState,
  activeTask,
  remaining,
  snapshot,
  changed,
  runCommand,
};
