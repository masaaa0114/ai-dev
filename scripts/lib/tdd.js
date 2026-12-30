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
  join: "合流待ち（別の作業場所では完了）",
  done: "完了",
};

// 製品コード・テストのどちらでもないもの（成果物・設定・状態）。
// Windows では大文字と小文字を区別しないので、/i で比べる。
const IGNORED = [/^\.ai-dev\//i, /^specs\//i, /^docs\//i, /^\.claude\//i, /^\.git\//i, /^PATH\.md$/i];
const TEST_PATTERNS = [
  /(^|\/)(tests?|__tests__)\//i,
  /(^|\/)test_[^/]+$/i,
  /[._-]tests?\.[a-z0-9]+$/i,
  /[._-]spec\.[a-z0-9]+$/i,
  /_test\.[a-z0-9]+$/i,
];

// パスの区切りを / にそろえ、先頭の ./ を取る。
function normRel(p) {
  return p.replace(/\\/g, "/").replace(/^\.\//, "");
}

// TDD の柵の対象外のファイル（文書・設定など）か。
function isIgnored(rel) {
  return IGNORED.some((re) => re.test(normRel(rel)));
}

// tasks.md の「テストのファイル」に書かれたものも、テストとして扱う。
function isTestFile(rel, extra = []) {
  const r = normRel(rel);
  // conftest.py はテストの土台（fixture・モンキーパッチ）なので、テストとして扱う（green・refactor で書きかえると、テストを弱められるため）。
  // 編集できるのは、tasks.md の「テストのファイル」に書かれたときの red の段階だけ（pre-tool.js が止める）。
  if (isConftest(r)) return true;
  return TEST_PATTERNS.some((re) => re.test(r)) || extra.map(normRel).includes(r);
}

// conftest.py か。
function isConftest(rel) {
  return /(^|\/)conftest\.py$/i.test(normRel(rel));
}

// 機能の tasks.md から、タスクの一覧を読み取る。
function parseTasks(root, featureId) {
  const file = path.join(root, "specs", featureId, "tasks.md");
  return fs.existsSync(file) ? trace.parseTasks(fs.readFileSync(file, "utf8")) : [];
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

// root が、タスクを並べて進めるための別の作業場所（レーン）なら、その場所を返す。本体なら null。
// 自分の state.json を持つ worktree（人が別に開いたもの）は、本体として扱う。
function laneDir(root) {
  const git = path.join(root, ".git");
  if (fs.existsSync(path.join(root, ".ai-dev", "state.json")) || !fs.existsSync(git) || !fs.statSync(git).isFile()) return null;
  return c.mainRoot(root) ? c.realPath(root) : null;
}

// タスクの記録が、lane（本体なら null）で進めているものか。
function inLane(entry, lane) {
  return lane ? !!entry.lane && c.norm(entry.lane.dir) === c.norm(lane) : !entry.lane;
}

// 着手中（red・green・refactor）のタスクの ID を返す。なければ null。lane: 別の作業場所で進めるときの、その場所。
function activeTask(f, lane = null) {
  return Object.keys(f.tdd || {}).find((id) => ACTIVE.includes(f.tdd[id].step) && inLane(f.tdd[id], lane)) || null;
}

// 今の作業の対象の機能。レーンでは、そのタスクを始めた機能（途中で本体の機能を切りかえても、取り違えないように）。
function currentFeature(state, lane = null) {
  const own = lane && Object.keys(state.features).find((id) => activeTask(state.features[id], lane));
  return own || state.current;
}

// まだ完了していないタスクの ID の一覧を返す。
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

// git に入っていない（未追跡の）ファイルの、名前と内容のハッシュ。文書・設定など（isIgnored）と、準備で作る git の設定は除く。
function untracked(root) {
  const g = spawnSync("git", ["ls-files", "-o", "--exclude-standard", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const out = {};
  for (const rel of (g.stdout || "").split("\0").filter(Boolean)) {
    if (isIgnored(rel) || /^\.git(ignore|attributes)$/.test(rel)) continue;
    try {
      out[normRel(rel)] = crypto.createHash("sha256").update(fs.readFileSync(path.join(root, rel))).digest("hex");
    } catch {
      continue; // 消されたファイル・フォルダ（入れ子のリポジトリなど）
    }
  }
  return out;
}

// タスクを始める前からあり、始めてから変わっていない未追跡のファイル。タスクで作ったものではないので、コミットに入れない。
// before: 始めたときの untracked の結果（記録がなければ、なし）。
function foreign(root, before) {
  if (!before || !Object.keys(before).length) return [];
  const now = untracked(root);
  return Object.keys(before).filter((p) => now[p] === before[p]);
}

// 追加・変更・削除されたファイルの一覧。
function changed(before, after) {
  const out = [];
  for (const k of new Set([...Object.keys(before || {}), ...Object.keys(after || {})])) if ((before || {})[k] !== (after || {})[k]) out.push(k);
  return out.sort();
}

// 全タスクの「テストのファイル」（tasks.md と修正タスク）。テストの置き場所が決まりと違うものも、テストとして数えるため。
function extraTests(root, featureId, f) {
  return [...new Set(allTasks(root, featureId, f).flatMap((t) => t.testFiles || []))];
}

// 出力の全文を残す上限（これより長いときは、最後のほうを残す）。
const OUT_MAX = 4 * 1024 * 1024;

// コマンドを実行し、終了コード・出力の最後の30行・全文・コマンド自体が動かなかったかを返す。
function runCommand(root, cmd) {
  const r = spawnSync(cmd, { cwd: root, shell: true, encoding: "utf8", timeout: 10 * 60 * 1000, maxBuffer: 64 * 1024 * 1024 });
  const text = `${r.stdout || ""}${r.stderr || ""}`.trimEnd();
  // tail は画面に見せる最後の 30 行。カバレッジの表などを読むときは out（全文）を使う。
  const tail = text.split(/\r?\n/).slice(-30).join("\n");
  const out = text.length > OUT_MAX ? text.slice(-OUT_MAX) : text;
  // コマンドがない（127）・Windows でコマンドが見つからない（9009 / 'is not recognized'）は、テストの失敗ではない。
  const broken = !!r.error || r.status === 127 || r.status === 9009 || /is not recognized as an internal or external command|command not found/i.test(text);
  return { code: r.status, tail, out, broken, error: r.error ? String(r.error.message) : null };
}

// red で動かせるテストのファイル（文書・データ・conftest.py などの土台は含めない）。
// tasks.md に書かれたものか、名前でテストと分かるもの。1つでもシェルで特別な意味を持つ文字があれば、空にして全部のテストに任せる。
const NOT_CODE = /\.(json|ya?ml|toml|csv|tsv|txt|md|html?|xml|snap|sql)$/i;
function runnableTests(files, listed = []) {
  const names = listed.map(normRel);
  const out = files.map(normRel).filter((p) => !isConftest(p) && !NOT_CODE.test(p) && (names.includes(p) || TEST_PATTERNS.slice(1).some((re) => re.test(p))));
  return out.every((p) => /^[\p{L}\p{N}_.][\p{L}\p{N}_./-]*$/u.test(p)) ? out : [];
}

// test_file_command の項目がない（この項目ができる前に準備した）プロジェクトの標準。pytest だけの単純な命令のときだけ決める。
// 空文字にしてあるときは、人が「使わない」と決めたものとして、ここには来ない。
function defaultFileCommand(testCommand) {
  const m = String(testCommand || "").trim().match(/^((?:python3?|py) -m pytest|pytest)(?: -q)?(?: -n (?:auto|\d+))?$/);
  return m ? `${m[1]} {files}` : "";
}

// test_file_command の {files} に、テストのファイルを入れたコマンド。設定やファイルがなければ null。
function fileCommand(config, files) {
  const cmd = config.test_file_command === undefined ? defaultFileCommand(config.test_command) : config.test_file_command;
  if (typeof cmd !== "string" || !cmd.includes("{files}") || !files.length) return null;
  return cmd.split("{files}").join(files.join(" "));
}

// 確かめた中身が今と同じかを比べるための印（今のコミットと、テスト・lint のコマンド）。コミットしていない変更があれば null。
// before: 始める前からある未追跡のファイル（foreign を参照）。変わっていなければ、変更とは数えない。
function verifiedMark(root, config, before) {
  const run = (...args) => spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const head = run("rev-parse", "HEAD");
  const status = run("status", "--porcelain", "--untracked-files=all", "--no-renames", "-z");
  if (head.status !== 0 || status.status !== 0) return null;
  const skip = new Set(foreign(root, before).map((p) => `?? ${prefix(root)}${p}`));
  if (status.stdout.split("\0").some((l) => l && !skip.has(l))) return null;
  return JSON.stringify([head.stdout.trim(), config.test_command || "", config.lint_command || ""]);
}

// リポジトリの一番上から見た、root の場所（一番上なら空）。git status の名前は、一番上から数えるため。
function prefix(root) {
  return (spawnSync("git", ["rev-parse", "--show-prefix"], { cwd: root, encoding: "utf8" }).stdout || "").trim();
}

// TDD の決まりの例外を使った記録（back・reset-base・red の免除・back のあとの red）。レビューで人と AI が確かめる。
const EXCEPTION_EVENTS = {
  back: "red に戻した（back）",
  "reset-base": "製品コードの基準を取り直した（reset-base）",
  "red-waived": "red を免除した（--waive）",
  "red-after-back": "back のあと、最初から通るテストで red を記録した",
};

// TDD の例外の記録（back・reset-base・red の免除など）を、タスクごとに集める。
function exceptions(f) {
  const out = [];
  for (const id of Object.keys((f && f.tdd) || {}).sort()) {
    for (const h of f.tdd[id].history || []) {
      if (!EXCEPTION_EVENTS[h.event]) continue;
      const files = [...(h.tests || []), ...(h.files || [])];
      out.push({ task: id, event: h.event, label: EXCEPTION_EVENTS[h.event], reason: h.reason || "", at: h.at || "", files });
    }
  }
  return out;
}

module.exports = {
  ACTIVE,
  STEP_LABELS,
  isIgnored,
  isTestFile,
  isConftest,
  extraTests,
  exceptions,
  parseTasks,
  allTasks,
  syncState,
  activeTask,
  laneDir,
  currentFeature,
  remaining,
  snapshot,
  untracked,
  foreign,
  runnableTests,
  fileCommand,
  verifiedMark,
  changed,
  runCommand,
};
