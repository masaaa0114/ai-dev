// タスクを並べて進めるための処理。1つのタスクを、別の作業場所（git worktree。以下「レーン」）で進め、終わったら本体に合流する。
// 並べてよいのは、依存が終わっていて、変えるファイルが分かっていて、ほかと重ならないタスクだけ（分からないものは、本体で1つずつ進める）。
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const c = require("./common");
const trace = require("./trace");
const tdd = require("./tdd");
const brief = require("./brief");

// 並べる数の上限（config.json の max_parallel）。数でない・1以下なら 1（並べない）。
function limit(config) {
  const n = Math.floor(Number(config && config.max_parallel));
  return n > 1 ? n : 1;
}

// dir で git を実行する。
function git(dir, ...args) {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return { ok: r.status === 0, out: (r.stdout || "").trim(), text: `${r.stdout || ""}${r.stderr || ""}`.trim() || (r.error ? String(r.error.message) : "") };
}

// コミットしていない製品コード・テストの一覧（成果物や設定は除く）。
// untracked を false にすると、git に入っていないファイル（人の作業用のものなど）は数えない。合流で上書きになるときは、git が断る。
function dirtyCode(dir, { untracked = true } = {}) {
  const r = spawnSync("git", ["status", "--porcelain", `--untracked-files=${untracked ? "all" : "no"}`, "--no-renames", "-z"], { cwd: dir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) return ["（git status が動きません）"];
  return r.stdout.split("\0").filter(Boolean).map((l) => l.slice(3)).filter((p) => !tdd.isIgnored(p));
}

// タスクが変えるファイルの名前（フォルダは除く）。known: 製品コードのファイルが、plan の「作る・変えるファイル」と照らして分かるか。
function touched(home, featureId, task) {
  const tests = new Set((task.testFiles || []).map((f) => f.split(/[\\/]/).pop().toLowerCase()));
  const file = path.join(home, "specs", featureId, "plan.md");
  const plan = fs.existsSync(file) ? trace.editBlock(fs.readFileSync(file, "utf8"), "files") || "" : "";
  const planned = new Set((plan.match(/[^\s`|（）()、,]+\.[A-Za-z0-9]+/g) || []).map((f) => f.split(/[\\/]/).pop().toLowerCase()));
  // `quarters.buildQuarters` のような「ファイル.関数」の書き方は、plan にあるそのファイル（quarters.py）として数える。
  const stem = (n) => n.replace(/\.[^.]+$/, "");
  const names = [...new Set(brief.fileNames(task).map((n) => n.toLowerCase()).flatMap((n) => {
    const same = tests.has(n) || planned.has(n) ? [] : [...planned].filter((p) => stem(p) === stem(n));
    return same.length ? same : [n];
  }))];
  return { names, known: tests.size > 0 && names.some((n) => !tests.has(n) && planned.has(n)) };
}

// レーンで進めているタスクの ID（合流待ちも含む）。
function running(f) {
  return Object.keys((f && f.tdd) || {}).filter((id) => f.tdd[id].lane);
}

// task を、others（いっしょに進めるタスク）と並べられない理由。並べられるなら null。
function overlap(home, featureId, task, others) {
  const mine = touched(home, featureId, task);
  if (!mine.known) return "変えるファイルが分かりません（「やること」に、plan の表にあるファイルの名前がありません）";
  for (const o of others) {
    const theirs = touched(home, featureId, o);
    const same = mine.names.filter((n) => theirs.names.includes(n));
    if (same.length) return `${o.id} と同じファイルを変えます（${same.join("・")}）`;
  }
  return null;
}

// 今、並べて始められるタスク。ready は依存が終わった未着手のタスク（番号の順）。
function pick(home, featureId, f, tasks, ready, config) {
  const chosen = tasks.filter((t) => running(f).includes(t.id));
  const free = limit(config) - chosen.length;
  const out = [];
  for (const t of ready) {
    if (out.length >= free) break;
    if (!overlap(home, featureId, t, [...chosen, ...out])) out.push(t);
  }
  return out;
}

// レーンの作業場所を、機能のブランチの先頭にそろえ、タスク用のブランチを作る。{ lane } か { error } を返す。
function open(home, dir, id) {
  const head = git(home, "rev-parse", "HEAD");
  const target = git(home, "branch", "--show-current");
  if (!head.ok || !target.out) return { error: "本体が、どのブランチの上にもありません。機能のブランチに切りかえてください。" };
  // main への合流は人だけが行う。
  if (/^(main|master)$/.test(target.out)) return { error: `本体が ${target.out} の上にあります。並べて進めるには、機能のブランチに切りかえてください（${target.out} への合流は人が行います）。` };
  const dirty = dirtyCode(home, { untracked: false });
  if (dirty.length) return { error: `本体に、コミットしていないコードがあります。並べて始められません:\n- ${dirty.join("\n- ")}` };
  const st = git(dir, "status", "--porcelain", "--untracked-files=all");
  if (!st.ok || st.out) return { error: `この作業場所に、コミットしていない変更があります。新しい作業場所で始めてください。\n${st.text}` };
  const from = git(dir, "branch", "--show-current").out;
  const start = git(dir, "rev-parse", "HEAD").out;
  let branch = `ai-dev/${id}`;
  for (let i = 2; git(home, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`).ok; i++) branch = `ai-dev/${id}-${i}`;
  const co = git(dir, "checkout", "-q", "-b", branch, head.out);
  if (!co.ok) return { error: `作業場所を機能のブランチにそろえられませんでした。\n${co.text}` };
  return { lane: { dir: c.realPath(dir).replace(/\\/g, "/"), branch, from, start, base: head.out, target: target.out } };
}

// 始めるのをやめて、作業場所を元のブランチに戻し、作ったブランチを消す（まだ何もコミットしていないときだけ使う）。
function cancel(home, dir, lane) {
  git(dir, "checkout", "-q", ...(lane.from ? [lane.from] : ["--detach", lane.start]));
  git(home, "branch", "-d", lane.branch);
}

// 作業場所を片づける。変更が残っていれば git が断るので、そのまま残す。片づけられなかったときの説明を返す。
function close(home, lane, { merged }) {
  const notes = [];
  if (fs.existsSync(lane.dir)) {
    const r = git(home, "worktree", "remove", lane.dir);
    if (!r.ok) notes.push(`作業場所 ${lane.dir} は片づけられなかったので、残しています（${r.text}）。`);
  }
  // -d は、合流していないブランチを消さない。
  if (merged) for (const b of [lane.branch, lane.from]) if (b && b !== lane.target) git(home, "branch", "-d", b);
  return notes;
}

module.exports = { limit, git, dirtyCode, touched, running, overlap, pick, open, cancel, close };
