// ai-dev の scripts とフックが共通で使う処理（場所の解決・state.json・config.json・PATH.md）。
const fs = require("fs");
const path = require("path");

// 工程の順番。工程ごとの成果物のファイル名（ないものは成果物が md ではない工程）。
const PHASES = ["request", "requirements", "spec", "plan", "tasks", "implement", "review", "acceptance"];
const PHASE_FILES = {
  request: "request.md",
  requirements: "requirements.md",
  spec: "spec.md",
  plan: "plan.md",
  tasks: "tasks.md",
  review: "review.md",
};
// 今の版で作ってある工程。ほかの工程は start で止める。
const IMPLEMENTED = ["request", "requirements", "spec", "plan", "tasks", "implement", "review", "acceptance"];

const PHASE_LABELS = {
  request: "要望書",
  requirements: "要件定義",
  spec: "spec",
  plan: "設計（plan）",
  tasks: "tasks",
  implement: "実装",
  review: "レビュー",
  acceptance: "受け入れ",
  design: "design",
};

const DESIGN_LABELS = { in_progress: "作業中", paused: "中断", approved: "承認済み" };

// design の流れを使っている機能で、まだ承認されていないか
function designPending(f) {
  return !!(f.design && f.design.status !== "approved");
}

// .ai-dev/ があるフォルダをプロジェクトの本体とみなす。なければ null（ai-dev を使っていないプロジェクト）。
function findProjectRoot(startDir) {
  let dir = path.resolve(process.env.CLAUDE_PROJECT_DIR || startDir || process.cwd());
  for (;;) {
    if (fs.existsSync(path.join(dir, ".ai-dev"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function paths(root) {
  const aiDev = path.join(root, ".ai-dev");
  return {
    root,
    aiDev,
    state: path.join(aiDev, "state.json"),
    config: path.join(aiDev, "config.json"),
    templates: path.join(aiDev, "templates"),
    specs: path.join(root, "specs"),
    pathMd: path.join(root, "PATH.md"),
  };
}

function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function emptyState() {
  return { version: 1, current: null, features: {} };
}

function loadState(root) {
  return readJson(paths(root).state, emptyState());
}

// state.json を書くのは、この関数だけ。書くたびに PATH.md も作り直す。
function saveState(root, state) {
  const p = paths(root);
  fs.mkdirSync(p.aiDev, { recursive: true });
  fs.writeFileSync(p.state, JSON.stringify(state, null, 2) + "\n");
  fs.writeFileSync(p.pathMd, renderPathMd(state));
}

function loadConfig(root) {
  return readJson(paths(root).config, null);
}

function nextPhase(phase) {
  const i = PHASES.indexOf(phase);
  return i >= 0 && i < PHASES.length - 1 ? PHASES[i + 1] : null;
}

function prevPhase(phase) {
  const i = PHASES.indexOf(phase);
  return i > 0 ? PHASES[i - 1] : null;
}

// 比較用に、区切りを / にそろえ、Windows では大文字と小文字を区別しない。
function norm(p) {
  const s = path.resolve(p).replace(/\\/g, "/");
  return process.platform === "win32" ? s.toLowerCase() : s;
}

function relFromRoot(root, file) {
  return path.relative(root, path.resolve(root, file)).replace(/\\/g, "/");
}

// specs/001-xxx/<工程のファイル> なら { featureId, phase } を返す。
function phaseFileInfo(root, file) {
  const rel = relFromRoot(root, file);
  const m = rel.match(/^specs\/(\d{3}-[^/]+)\/([^/]+\.md)$/i);
  if (!m) return null;
  const phase = Object.keys(PHASE_FILES).find((k) => PHASE_FILES[k].toLowerCase() === m[2].toLowerCase());
  if (!phase) return null;
  return { featureId: m[1], phase };
}

function featureNumber(featureId) {
  return featureId.slice(0, 3);
}

function renderPathMd(state) {
  const lines = [
    "<!-- ai-dev が .ai-dev/state.json から自動で作るファイルです。編集しないでください。 -->",
    "# 進み具合",
    "",
  ];
  const ids = Object.keys(state.features).sort();
  if (ids.length === 0) {
    lines.push("まだ機能はありません。`/ai-dev:dev` で始めます。");
    return lines.join("\n") + "\n";
  }
  lines.push("| 機能 | 今の工程 | 状態 | 承認済み |", "| --- | --- | --- | --- |");
  for (const id of ids) {
    const f = state.features[id];
    const mark = id === state.current ? "▶ " : "";
    const approvedList = f.approved.map((p) => PHASE_LABELS[p] || p);
    if (f.design) approvedList.push(`design（${DESIGN_LABELS[f.design.status] || f.design.status}）`);
    const approved = approvedList.join("・") || "なし";
    lines.push(`| ${mark}${id} | ${PHASE_LABELS[f.phase] || f.phase} | ${statusLabel(f.status)} | ${approved} |`);
  }
  const cur = state.current && state.features[state.current];
  if (cur && cur.resume_note) {
    const n = cur.resume_note;
    lines.push("", `## 中断メモ（${state.current}）`, `- やったこと: ${n.done || "-"}`, `- 次にやること: ${n.next || "-"}`);
    if (n.open_questions && n.open_questions.length) lines.push(`- 未解決の質問: ${n.open_questions.join(" / ")}`);
  }
  return lines.join("\n") + "\n";
}

function statusLabel(s) {
  return { not_started: "未着手", in_progress: "作業中", paused: "一時中断" }[s] || s;
}

// テスト名・本文に ID が入っているか。ハイフン形式（005-AC-09-01）のほか、アンダースコア・空白区切り（test_005_AC_09_01）も同じ ID として数える。
function mentionsId(text, id) {
  const parts = String(id).split(/[-_]/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`(?<![A-Za-z0-9])${parts.join("[-_ ]")}(?![0-9])`, "i").test(String(text));
}

module.exports = {
  mentionsId,
  PHASES,
  PHASE_FILES,
  PHASE_LABELS,
  IMPLEMENTED,
  DESIGN_LABELS,
  designPending,
  findProjectRoot,
  paths,
  loadState,
  saveState,
  emptyState,
  loadConfig,
  nextPhase,
  prevPhase,
  norm,
  relFromRoot,
  phaseFileInfo,
  featureNumber,
  statusLabel,
};
