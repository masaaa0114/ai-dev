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
// state.js start で始められる工程（今はすべての工程）。工程を足すときに、作り終えるまで start を止めるための一覧。
// 人の承認がいるか（advance で進むか）は、ここではなく state.js の cmdAdvance と skills/dev/SKILL.md §1.2 で決まる。
const IMPLEMENTED = ["request", "requirements", "spec", "plan", "tasks", "implement", "review", "acceptance"];

const PHASE_LABELS = {
  request: "要望書（request）",
  requirements: "要件定義（requirements）",
  spec: "仕様（spec）",
  plan: "実装計画（plan）",
  tasks: "タスク分け（tasks）",
  implement: "実装（implement）",
  review: "レビュー（review）",
  acceptance: "受け入れ（acceptance）",
  ui: "UI設計（ui）",
};

const UI_LABELS = { in_progress: "作業中", paused: "中断", approved: "承認済み" };

// UI設計の流れを使っている機能で、まだ承認されていないか
function uiPending(f) {
  return !!(f.ui && f.ui.status !== "approved");
}

// 改名前の名前。新しい名前のファイルがなく、古い名前のファイルがあれば、古いほうを読む（改名はしない）。
const LEGACY_NAMES = { "ui.md": "design.md", ui: "design", "plan-verdict.md": "design-check.md", "review-verdict.md": "ai-review.md" };

// 機能のフォルダで使うファイル名を返す。新しい名前のファイルがなく、改名前の名前のファイルがあれば、古いほうの名前。
function featureFile(root, featureId, name) {
  const dir = path.join(root, "specs", featureId);
  const old = LEGACY_NAMES[name];
  return old && !fs.existsSync(path.join(dir, name)) && fs.existsSync(path.join(dir, old)) ? old : name;
}

// 改名前の state.json のキー（design）を、今のキー（ui）に読み替える。
function migrateState(state) {
  for (const f of Object.values(state.features || {})) {
    if (!f.design) continue;
    f.ui = f.ui || f.design;
    delete f.design;
  }
  return state;
}

// Windows の Git Bash の書き方（/c/dev/x・/cygdrive/c/dev/x）を、C:/dev/x に直す。ほかの OS ではそのまま。
function fromMsys(p) {
  const s = String(p == null ? "" : p);
  if (process.platform !== "win32") return s;
  const m = s.match(/^\/(?:cygdrive\/)?([a-zA-Z])(?=\/|$)(.*)$/);
  return m ? `${m[1].toUpperCase()}:${m[2] || "/"}` : s;
}

// 実体のパス（シンボリックリンクや短い名前をたどった先）。まだないファイルは、ある親までさかのぼって実体を求め、残りをつなぐ。
function realPath(p) {
  let cur = path.resolve(fromMsys(p));
  const rest = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(cur), ...rest);
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return path.resolve(fromMsys(p));
      rest.unshift(path.basename(cur));
      cur = parent;
    }
  }
}

// start から親のフォルダへたどり、.ai-dev/ のある場所を返す。見つからなければ null。
function walkUp(start) {
  let dir = path.resolve(fromMsys(start));
  for (;;) {
    if (fs.existsSync(path.join(dir, ".ai-dev"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

// .ai-dev/ があるフォルダをプロジェクトの本体とみなす。なければ null（ai-dev を使っていないプロジェクト）。
// 作業の場所（startDir）からさかのぼるのが先。見つからなければ CLAUDE_PROJECT_DIR を使う
// （isolation: "worktree" のサブエージェントは、本体の下の別のフォルダで動くため）。
function findProjectRoot(startDir) {
  const found = walkUp(startDir || process.cwd());
  if (found) return found;
  return process.env.CLAUDE_PROJECT_DIR ? walkUp(process.env.CLAUDE_PROJECT_DIR) : null;
}

// state.json を置く場所。worktree（.claude/worktrees/ の下など）には state.json がない（git で管理しない）ので、
// 本体（CLAUDE_PROJECT_DIR）の state.json を共有する。
function stateRoot(root) {
  if (fs.existsSync(path.join(root, ".ai-dev", "state.json"))) return root;
  const env = process.env.CLAUDE_PROJECT_DIR;
  const main = env ? walkUp(env) : null;
  if (main && norm(main) !== norm(root) && norm(root).startsWith(norm(main) + "/") && fs.existsSync(path.join(main, ".ai-dev", "state.json"))) return main;
  // シェルから動かすと CLAUDE_PROJECT_DIR がないことがあるので、.git からも本体を探す。
  const owner = mainRoot(root);
  return owner && fs.existsSync(path.join(owner, ".ai-dev", "state.json")) ? owner : root;
}

// root が別の作業場所（git worktree）なら、その本体のフォルダを返す。本体そのものなら null。
// worktree の .git は「gitdir: <本体>/.git/worktrees/<名前>」と書かれたファイルなので、そこから本体が分かる。
// .git から分からないときは、CLAUDE_PROJECT_DIR の下にあるかで見分ける。
function mainRoot(root) {
  const usable = (dir) => dir && norm(dir) !== norm(root) && fs.existsSync(path.join(dir, ".ai-dev"));
  const git = path.join(root, ".git");
  if (fs.existsSync(git) && fs.statSync(git).isFile()) {
    const m = fs.readFileSync(git, "utf8").match(/^gitdir:\s*(.+?)\s*$/m);
    const dir = m && path.resolve(root, m[1]).replace(/\\/g, "/").match(/^(.+)\/\.git\/worktrees\/[^/]+$/);
    if (dir && usable(dir[1])) return realPath(dir[1]);
  }
  const env = process.env.CLAUDE_PROJECT_DIR && walkUp(process.env.CLAUDE_PROJECT_DIR);
  if (!usable(env)) return null;
  const main = realPath(env);
  return norm(realPath(root)).startsWith(norm(main) + "/") ? main : null;
}

// プロジェクトで使う場所（.ai-dev・state.json・config.json・templates・specs・PATH.md）をまとめて返す。
function paths(root) {
  const aiDev = path.join(root, ".ai-dev");
  const home = stateRoot(root);
  return {
    root,
    aiDev,
    state: path.join(home, ".ai-dev", "state.json"),
    config: path.join(aiDev, "config.json"),
    templates: path.join(aiDev, "templates"),
    specs: path.join(root, "specs"),
    pathMd: path.join(home, "PATH.md"),
  };
}

// JSON ファイルを読む。ないときは fallback を返す。
function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

// 空の state.json の中身を返す。
function emptyState() {
  return { version: 1, current: null, features: {} };
}

// state.json を読む（ないときは空。古い形なら新しい形に直す）。
function loadState(root) {
  return migrateState(readJson(paths(root).state, emptyState()));
}

// state.json を書くのは、この関数だけ。書くたびに PATH.md も作り直す。
// 同じフォルダの一時ファイルに書いてから置きかえる（途中で止まったり、同時に書いたりしても、壊れた JSON を残さない）。
function saveState(root, state) {
  const p = paths(root);
  fs.mkdirSync(path.dirname(p.state), { recursive: true });
  writeAtomic(p.state, JSON.stringify(state, null, 2) + "\n");
  writeAtomic(p.pathMd, renderPathMd(state));
}

// state.json の「読む → 変える → 書く」を、ほかのプロセスと重ねないための鍵。取れたら、放す関数を返す。
// 並べて進めるタスクの記録が、互いに上書きして消えないようにする。止まったプロセスの鍵は、取り直す。
const LOCK_WAIT_MS = 20000;
const LOCK_STALE_MS = 10 * 60 * 1000;
let held = 0;
let releaseNow = null;
function lockState(root) {
  if (held) {
    held++;
    return () => void held--;
  }
  const home = stateRoot(root);
  // git add で拾われないように、.git の中に置く（.git がフォルダでなければ .ai-dev の中）。
  const gitDir = path.join(home, ".git");
  const file = path.join(fs.existsSync(gitDir) && fs.statSync(gitDir).isDirectory() ? gitDir : path.join(home, ".ai-dev"), "ai-dev-state.lock");
  const until = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      fs.writeFileSync(file, String(process.pid), { flag: "wx" });
      break;
    } catch (err) {
      if (!["EEXIST", "EPERM", "EBUSY", "EACCES"].includes(err.code)) throw err;
      if (staleLock(file)) {
        // 名前を変えてから消す（同時に取り直そうとしたとき、片方だけが成功する）。
        const old = `${file}.${process.pid}.old`;
        try {
          fs.renameSync(file, old);
          fs.unlinkSync(old);
        } catch {
          // ほかのプロセスが先に取り直した
        }
      } else if (Date.now() > until) throw new Error(`state.json をほかの処理が使っています（${file}）。少し待って、もう一度実行してください。`);
      sleepMs(25);
    }
  }
  held = 1;
  const release = () => {
    if (!held || --held) return;
    try {
      fs.unlinkSync(file);
    } catch {
      // もう消えている
    }
  };
  // 途中で process.exit しても、鍵を残さない（動き続ける画面のサーバーで何度も足さないように、登録は1回だけ）。
  if (!releaseNow) process.once("exit", () => {
    if (held) {
      held = 1;
      releaseNow();
    }
  });
  releaseNow = release;
  return release;
}

// 鍵を持ったプロセスが、もう動いていないか（または長く残りすぎているか）。
function staleLock(file) {
  try {
    if (Date.now() - fs.statSync(file).mtimeMs > LOCK_STALE_MS) return true;
    const pid = Number(fs.readFileSync(file, "utf8"));
    if (!pid) return false;
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return err.code === "ESRCH";
  }
}

// 指定したミリ秒だけ待つ（同期で）。
function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// 一時ファイルに書いてから置きかえることで、途中で壊れたファイルを残さずに書く。
function writeAtomic(file, text) {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`);
  fs.writeFileSync(tmp, text);
  // Windows では、ほかのプロセスが開いている間は置きかえに失敗することがあるので、少し待って何度か試す。
  for (let i = 0; ; i++) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (err) {
      if (i >= 20 || !["EPERM", "EBUSY", "EACCES"].includes(err.code)) {
        try {
          fs.unlinkSync(tmp);
        } catch {
          // 消せなくても、元のエラーを伝える
        }
        throw err;
      }
      sleepMs(25);
    }
  }
}

// config.json を読む。ないときは null。
function loadConfig(root) {
  return readJson(paths(root).config, null);
}

// 次の工程を返す。最後なら null。
function nextPhase(phase) {
  const i = PHASES.indexOf(phase);
  return i >= 0 && i < PHASES.length - 1 ? PHASES[i + 1] : null;
}

// 前の工程を返す。最初なら null。
function prevPhase(phase) {
  const i = PHASES.indexOf(phase);
  return i > 0 ? PHASES[i - 1] : null;
}

// 比較用に、区切りを / にそろえ、Windows では大文字と小文字を区別しない。
function norm(p) {
  const s = path.resolve(fromMsys(p)).replace(/\\/g, "/");
  return process.platform === "win32" ? s.toLowerCase() : s;
}

// プロジェクトの場所からの相対パスを / 区切りで返す。
function relFromRoot(root, file) {
  return path.relative(root, path.resolve(root, fromMsys(file))).replace(/\\/g, "/");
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

// 機能 ID の先頭3桁（番号）を返す。
function featureNumber(featureId) {
  return featureId.slice(0, 3);
}

// state.json から PATH.md（機能ごとの進み具合の表と中断メモ）の中身を作る。
function renderPathMd(state) {
  const lines = [
    "<!-- ai-dev が .ai-dev/state.json から自動で作るファイルです。編集しないでください。 -->",
    "# 進み具合",
    "",
  ];
  const ids = Object.keys(state.features).sort();
  // 承認済みの機能台帳のうち、まだ作り始めていない機能（作る順）。
  const planned = ((state.feature_list && state.feature_list.items) || []).filter((it) => !ids.some((id) => id.slice(4) === it.slug));
  const plannedLines = planned.length ? ["", "## これから作る機能（機能台帳の順）", ...planned.map((it) => `- ${it.slug}: ${it.goal}${it.deps.length ? `（依存: ${it.deps.join("・")}）` : ""}`)] : [];
  if (ids.length === 0) {
    lines.push("まだ機能はありません。`/ai-dev:dev` で始めます。", ...plannedLines);
    return lines.join("\n") + "\n";
  }
  lines.push("| 機能 | 今の工程 | 状態 | 承認済み |", "| --- | --- | --- | --- |");
  for (const id of ids) {
    const f = state.features[id];
    const mark = id === state.current ? "▶ " : "";
    const approvedList = f.approved.map((p) => PHASE_LABELS[p] || p);
    if (f.ui) approvedList.push(`${PHASE_LABELS.ui}＝${UI_LABELS[f.ui.status] || f.ui.status}`);
    const approved = approvedList.join("・") || "なし";
    lines.push(`| ${mark}${id} | ${PHASE_LABELS[f.phase] || f.phase} | ${statusLabel(f.status)} | ${approved} |`);
  }
  const cur = state.current && state.features[state.current];
  if (cur && cur.resume_note) {
    const n = cur.resume_note;
    lines.push("", `## 中断メモ（${state.current}）`, `- やったこと: ${n.done || "-"}`, `- 次にやること: ${n.next || "-"}`);
    if (n.open_questions && n.open_questions.length) lines.push(`- 未解決の質問: ${n.open_questions.join(" / ")}`);
  }
  lines.push(...plannedLines);
  return lines.join("\n") + "\n";
}

// 状態（not_started など）を日本語の表示にする。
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
  UI_LABELS,
  uiPending,
  featureFile,
  findProjectRoot,
  stateRoot,
  mainRoot,
  fromMsys,
  realPath,
  writeAtomic,
  paths,
  loadState,
  saveState,
  lockState,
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
