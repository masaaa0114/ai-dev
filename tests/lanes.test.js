// タスクを並べて進める（別の作業場所＝git worktree）ときのテスト。記録が消えないこと、柵が場所ごとに効くこと、確かめ終わったものだけが本体に入ることを確かめる。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { spawn, spawnSync } = require("child_process");
const h = require("./helpers");
const common = require("../scripts/lib/common");
const lanes = require("../scripts/lib/lanes");

const TDD = path.join(__dirname, "..", "scripts", "tdd.js");
const A = "001-T-01";
const B = "001-T-02";

// 環境変数。シェルから動かすときと同じく、CLAUDE_PROJECT_DIR は渡さない。
function env() {
  const e = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
  delete e.CLAUDE_PROJECT_DIR;
  return e;
}

// dir で tdd.js を動かし、終了コードと出力（標準出力とエラー）を返す。
function run(dir, ...args) {
  const r = spawnSync(process.execPath, [TDD, ...args], { cwd: dir, encoding: "utf8", env: env() });
  return { code: r.status, text: r.stdout + r.stderr };
}

// ファイルを書く（フォルダも作る）。
function put(dir, rel, text) {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
}

// タスクが3つ（T-01〜03）ある、実装の工程のプロジェクト。b: T-02 の「やること」、depB: T-02 の依存。
function project({ b = "`b.txt` を作る", depB = "なし", max = 3 } = {}) {
  const root = h.projectInImplement();
  const dir = path.join(root, "specs/001-login");
  const tasks = path.join(dir, "tasks.md");
  const text = fs.readFileSync(tasks, "utf8");
  const rows = [`| ${A} | \`a.txt\` を作る | | 001-SPEC-01 | tests/a.test.js | なし |`, `| ${B} | ${b} | | 001-SPEC-02 | tests/b.test.js | ${depB} |`, "| 001-T-03 | `c.txt` を作る | | 001-SPEC-03 | tests/c.test.js | 001-T-01 |"];
  fs.writeFileSync(tasks, text.replace(/\| 001-T-01 \|[\s\S]*?(?=<!-- \/EDIT:tasks -->)/, rows.join("\n") + "\n"));
  const plan = path.join(dir, "plan.md");
  fs.writeFileSync(plan, fs.readFileSync(plan, "utf8").replace(/(<!-- EDIT:files -->)[\s\S]*?(<!-- \/EDIT:files -->)/, "$1\n| ファイル | 何をするか | 対象SPEC |\n| --- | --- | --- |\n| `src/a.txt` | a | 001-SPEC-01 |\n| `src/b.txt` | b | 001-SPEC-02 |\n| `src/c.txt` | c | 001-SPEC-03 |\n$2"));
  const cfg = path.join(root, ".ai-dev/config.json");
  fs.writeFileSync(cfg, JSON.stringify({ ...JSON.parse(fs.readFileSync(cfg, "utf8")), max_parallel: max }));
  h.git(root, "config", "user.name", "t");
  h.git(root, "config", "user.email", "t@example.com");
  h.git(root, "switch", "-q", "-c", "feature/x");
  h.git(root, "add", "-A");
  h.git(root, "commit", "-q", "-m", "prep");
  return root;
}

// Claude Code が作るのと同じ場所に、古いコミット（最初のコミット）から作業場所を作る。
function worktree(root, name) {
  const dir = path.join(root, ".claude", "worktrees", name);
  const first = h.git(root, "rev-list", "--max-parents=0", "HEAD").stdout.trim();
  const r = h.git(root, "worktree", "add", "-q", "-b", `worktree-${name}`, dir, first);
  assert.equal(r.status, 0, r.stderr);
  return dir;
}

// 作業場所で、タスクを red → green → refactor まで進める。
function finish(dir, name, spec, code = `src/${name}.txt`) {
  put(dir, `tests/${name}.test.js`, `// ${spec}\n`);
  for (const step of ["red", "green", "refactor"]) {
    if (step === "green") put(dir, code, name);
    const r = run(dir, step);
    assert.equal(r.code, 0, r.text);
  }
}

// 今の記録（state.json の、タスク id の1件）。
const entry = (root, id) => h.state(root).features["001-login"].tdd[id];
const head = (dir) => h.git(dir, "rev-parse", "HEAD").stdout.trim();

test("並べて進める: 2つを別の作業場所で終え、1つずつ合流すると、本体に両方が入って片づく", () => {
  const root = project();
  assert.match(run(root, "status").text, /並べて始められるタスク: 001-T-01・001-T-02（/);
  const [a, b] = [worktree(root, "a"), worktree(root, "b")];
  for (const [dir, id] of [[a, A], [b, B]]) {
    const r = run(dir, "start", id);
    assert.equal(r.code, 0, r.text);
    assert.match(r.text, new RegExp(`# タスクの資料: ${id}`));
  }
  assert.equal(entry(root, A).step, "red");
  assert.equal(entry(root, B).step, "red");
  const before = head(root);
  finish(a, "a", "001-SPEC-01");
  finish(b, "b", "001-SPEC-02");
  assert.equal(head(root), before, "合流するまで、本体は変わらない");
  assert.equal(entry(root, A).step, "join");
  const s = run(root, "status").text;
  assert.match(s, /合流できるタスク: 001-T-01・001-T-02/);
  assert.match(s, /001-T-03 .*001-T-01 の完了待ち/, "合流するまで、待っているタスクは始められない");
  assert.doesNotMatch(run(root, "join", A).text, /合流した状態でテスト/, "本体が進んでいなければ、同じ確認は省く");
  const j = run(root, "join", B);
  assert.equal(j.code, 0, j.text);
  assert.match(j.text, /合流した状態でテストを確認/);
  for (const f of ["src/a.txt", "src/b.txt", "tests/a.test.js", "tests/b.test.js"]) assert.ok(fs.existsSync(path.join(root, f)), f);
  assert.equal(entry(root, A).step, "done");
  assert.equal(entry(root, B).lane, undefined);
  assert.ok(!fs.existsSync(a) && !fs.existsSync(b), "作業場所が片づく");
  assert.doesNotMatch(h.git(root, "branch").stdout, /ai-dev\/|worktree-/);
  assert.equal(h.git(root, "status", "--porcelain").stdout.trim(), "");
  assert.match(run(root, "status").text, /着手できるタスク: 001-T-03/);
});

test("並べない条件: 同じファイル・ファイルが不明・依存待ち・上限・main の上・本体で作業中・未コミット", () => {
  const cases = [
    [{ b: "`a.txt` に足す" }, /同じファイルを変えます（a\.txt）/],
    [{ b: "何かを直す" }, /変えるファイルが分かりません/],
    [{ depB: A }, /001-T-01 が終わってから/],
    [{ max: 1 }, /並べない設定です/],
  ];
  for (const [opt, re] of cases) {
    const root = project(opt);
    assert.doesNotMatch(run(root, "status").text, /並べて始められる/);
    if (opt.max !== 1 && !opt.depB) assert.equal(run(worktree(root, "a"), "start", A).code, 0);
    const b = worktree(root, "b");
    const r = run(b, "start", B);
    assert.equal(r.code, 1);
    assert.match(r.text, re);
    assert.equal(entry(root, B).step, "pending");
  }
  const root = project();
  h.git(root, "switch", "-q", "-c", "main");
  assert.match(run(worktree(root, "m"), "start", A).text, /main の上にあります/);
  h.git(root, "switch", "-q", "feature/x");
  put(root, "src/z.txt", "z");
  h.git(root, "add", "src/z.txt");
  assert.match(run(worktree(root, "d"), "start", A).text, /コミットしていないコード[\s\S]*src\/z\.txt/);
  h.git(root, "rm", "-q", "-f", "src/z.txt");
  assert.equal(run(root, "start", A).code, 0);
  assert.match(run(worktree(root, "s"), "start", B).text, /本体で 001-T-01 を進めています/);
});

test("本体では、別の作業場所のタスクがある間は始められない", () => {
  const root = project();
  assert.equal(run(worktree(root, "a"), "start", A).code, 0);
  const r = run(root, "start", B);
  assert.equal(r.code, 1);
  assert.match(r.text, /別の作業場所で進めているタスクがあります/);
});

test("作業場所でテストが動かないときは、始めずに元へ戻す", () => {
  const root = project();
  // 本体にだけある部品（git で管理しない）がないと、失敗するテストの命令。
  put(root, "node_modules/x.txt", "x");
  put(root, ".gitignore", h.read(root, ".gitignore") + "\nnode_modules/\n");
  const cfg = path.join(root, ".ai-dev/config.json");
  fs.writeFileSync(cfg, JSON.stringify({ ...JSON.parse(fs.readFileSync(cfg, "utf8")), test_command: `node -e "process.exit(require('fs').existsSync('node_modules')?0:1)"` }));
  h.git(root, "commit", "-qam", "deps");
  const a = worktree(root, "a");
  const r = run(a, "start", A);
  assert.equal(r.code, 1);
  assert.match(r.text, /この作業場所ではテストが通りません/);
  assert.equal(entry(root, A).step, "pending");
  assert.equal(h.git(a, "branch", "--show-current").stdout.trim(), "worktree-a");
  assert.doesNotMatch(h.git(root, "branch").stdout, /ai-dev\//);
});

test("ぶつかったとき・合わせると通らないときは、本体を変えない。drop で未着手に戻し、書いたものは残す", () => {
  const root = project();
  const [a, b] = [worktree(root, "a"), worktree(root, "b")];
  run(a, "start", A);
  run(b, "start", B);
  put(a, "src/shared.txt", "a");
  // green の前に置いたファイルは red で止まるので、green の段階で書く。
  fs.unlinkSync(path.join(a, "src/shared.txt"));
  for (const [dir, n, s] of [[a, "a", "001-SPEC-01"], [b, "b", "001-SPEC-02"]]) {
    put(dir, `tests/${n}.test.js`, `// ${s}\n`);
    assert.equal(run(dir, "red").code, 0);
    put(dir, `src/${n}.txt`, n);
    put(dir, "src/shared.txt", n);
    assert.equal(run(dir, "green").code, 0);
    assert.equal(run(dir, "refactor").code, 0);
  }
  assert.equal(run(root, "join", A).code, 0);
  const before = head(root);
  const r = run(root, "join", B);
  assert.equal(r.code, 1);
  assert.match(r.text, /ぶつかった/);
  assert.equal(head(root), before);
  assert.equal(h.git(root, "status", "--porcelain").stdout.trim(), "");
  put(b, "src/more.txt", "途中");
  assert.equal(run(root, "drop", B).code, 1, "理由が要る");
  const d = run(root, "drop", B, "--reason", "ぶつかった");
  assert.equal(d.code, 0, d.text);
  assert.equal(entry(root, B).step, "pending");
  assert.ok(!fs.existsSync(b));
  assert.match(h.git(root, "ls-tree", "-r", "--name-only", `ai-dev/${B}`).stdout, /src\/more\.txt/, "途中のものもブランチに残る");
  assert.equal(run(root, "start", B).code, 0, "本体でやり直せる");
});

test("合わせるとテストが通らないときは、本体に入れない", () => {
  const root = project();
  // a と b の両方があると失敗するテストの命令
  const cfg = path.join(root, ".ai-dev/config.json");
  put(root, ".ai-dev/both.js", "const fs=require('fs');require('child_process');if(fs.existsSync('src/a.txt')&&fs.existsSync('src/b.txt'))process.exit(1);require('./fake-test.js')\n");
  fs.writeFileSync(cfg, JSON.stringify({ ...JSON.parse(fs.readFileSync(cfg, "utf8")), test_command: "node .ai-dev/both.js" }));
  h.git(root, "add", "-A");
  h.git(root, "commit", "-qm", "both");
  const [a, b] = [worktree(root, "a"), worktree(root, "b")];
  run(a, "start", A);
  run(b, "start", B);
  finish(a, "a", "001-SPEC-01");
  finish(b, "b", "001-SPEC-02");
  assert.equal(run(root, "join", A).code, 0);
  const before = head(root);
  assert.match(run(root, "join", B).text, /合わせると通りません/);
  assert.equal(head(root), before);
  assert.equal(entry(root, B).step, "join");
});

test("柵: 作業場所ごとの段階で止める。合流と取りやめは進行役だけ", () => {
  const root = project();
  const [a, b] = [worktree(root, "a"), worktree(root, "b")];
  run(a, "start", A);
  run(b, "start", B);
  put(a, "tests/a.test.js", "// 001-SPEC-01\n");
  assert.equal(run(a, "red").code, 0);
  const write = (cwd, file) => h.hook(root, "pre-tool.js", { cwd, agent_id: "x", tool_name: "Write", tool_input: { file_path: file, content: "x" } });
  assert.equal(write(a, path.join(a, "src/a.txt")).denied, false, "a は green なので製品コードを書ける");
  assert.equal(write(a, path.join(a, "tests/a.test.js")).denied, true);
  assert.equal(write(b, path.join(b, "src/b.txt")).denied, true, "b は red なので製品コードは書けない");
  assert.equal(write(b, path.join(b, "tests/b.test.js")).denied, false);
  assert.equal(write(a, path.join(b, "tests/b.test.js")).denied, true, "ほかの作業場所は書けない");
  assert.equal(write(a, path.join(root, "src/a.txt")).denied, true, "本体は書けない");
  assert.equal(write(root, path.join(root, "src/a.txt")).denied, true, "本体では何も始めていない");
  const sh = (extra) => h.hook(root, "pre-tool.js", { tool_name: "Bash", tool_input: { command: `node x/tdd.js join ${A}` }, ...extra });
  assert.equal(sh({ agent_id: "x" }).denied, true);
  assert.equal(sh({}).denied, false);
  assert.match(run(a, "join", A).text, /本体のフォルダ/);
});

test("同時に記録しても、ほかのタスクの記録と人の答えが消えない", async () => {
  const root = project();
  const [a, b] = [worktree(root, "a"), worktree(root, "b")];
  // 同時に始める（重ならないので両方始まる）
  const go = (dir, ...args) => new Promise((res) => {
    const p = spawn(process.execPath, [TDD, ...args], { cwd: dir, env: env(), stdio: "ignore" });
    p.on("close", res);
  });
  assert.deepEqual(await Promise.all([go(a, "start", A), go(b, "start", B)]), [0, 0]);
  put(a, "tests/a.test.js", "// 001-SPEC-01\n");
  put(b, "tests/b.test.js", "// 001-SPEC-02\n");
  const amend = new Promise((res) => {
    const p = spawn(process.execPath, [path.join(__dirname, "..", "scripts", "state.js"), "note", "--done", "x", "--next", "y"], { cwd: root, env: env(), stdio: "ignore" });
    p.on("close", res);
  });
  assert.deepEqual(await Promise.all([go(a, "red"), go(b, "red"), amend]), [0, 0, 0]);
  assert.equal(entry(root, A).step, "green");
  assert.equal(entry(root, B).step, "green");
  assert.equal(h.state(root).features["001-login"].resume_note.done, "x");
  assert.ok(!fs.existsSync(path.join(root, ".git/ai-dev-state.lock")));
});

test("同じファイルを変える2つを同時に始めても、片方だけが始まる", async () => {
  const root = project({ b: "`a.txt` に足す" });
  const dirs = [worktree(root, "a"), worktree(root, "b")];
  const codes = await Promise.all([A, B].map((id, i) => new Promise((res) => {
    const p = spawn(process.execPath, [TDD, "start", id], { cwd: dirs[i], env: env(), stdio: "ignore" });
    p.on("close", res);
  })));
  assert.deepEqual([...codes].sort(), [0, 1]);
  assert.equal([A, B].filter((id) => entry(root, id).step === "red").length, 1);
});

test("本体で2つを同時に始めても、片方だけが始まる", async () => {
  const root = project();
  const codes = await Promise.all([A, B].map((id) => new Promise((res) => spawn(process.execPath, [TDD, "start", id], { cwd: root, env: env(), stdio: "ignore" }).on("close", res))));
  assert.deepEqual([...codes].sort(), [0, 1]);
  assert.equal([A, B].filter((id) => entry(root, id).step === "red").length, 1);
});

test("本体に git に入っていないファイルがあっても、並べて始めて合流できる。そのファイルは変わらず、コミットにも入らない", () => {
  const root = project();
  put(root, "check me.py", "memo");
  const a = worktree(root, "a");
  const r = run(a, "start", A);
  assert.equal(r.code, 0, r.text);
  assert.match(r.text, /この作業場所にはありません: check me\.py/);
  finish(a, "a", "001-SPEC-01");
  const j = run(root, "join", A);
  assert.equal(j.code, 0, j.text);
  assert.equal(fs.readFileSync(path.join(root, "check me.py"), "utf8"), "memo");
  assert.equal(h.git(root, "log", "--all", "--oneline", "--", "check me.py").stdout, "");
});

test("合流で、本体の git に入っていないファイルを上書きするときは、合流せずに残す", () => {
  const root = project();
  const a = worktree(root, "a");
  assert.equal(run(a, "start", A).code, 0);
  finish(a, "a", "001-SPEC-01");
  put(root, "src/a.txt", "人のファイル");
  const before = head(root);
  const j = run(root, "join", A);
  assert.equal(j.code, 1);
  assert.match(j.text, /本体に合流できませんでした/);
  assert.equal(fs.readFileSync(path.join(root, "src/a.txt"), "utf8"), "人のファイル");
  assert.equal(head(root), before);
  assert.equal(entry(root, A).step, "join");
});

test("「ファイル.関数」の書き方も、plan のファイルとして重なりを見る", () => {
  const same = project({ b: "`a.makeThing` に足す" });
  assert.doesNotMatch(run(same, "status").text, /並べて始められる/);
  const other = project({ b: "`b.makeThing` を作る" });
  assert.match(run(other, "status").text, /並べて始められるタスク: 001-T-01・001-T-02/);
});

test("鍵: 止まったプロセスの鍵は取り直す。同時に数えても抜けない", async () => {
  const root = project();
  fs.writeFileSync(path.join(root, ".git/ai-dev-state.lock"), String(spawnSync(process.execPath, ["-e", ""]).pid));
  const lib = JSON.stringify(path.join(__dirname, "..", "scripts", "lib", "common.js"));
  const code = `const c=require(${lib});for(let i=0;i<20;i++){const r=c.lockState(process.argv[1]);const s=c.loadState(process.argv[1]);s.n=(s.n||0)+1;c.saveState(process.argv[1],s);r();}`;
  const codes = await Promise.all(Array.from({ length: 4 }, () => new Promise((res) => spawn(process.execPath, ["-e", code, root], { stdio: "ignore" }).on("close", res))));
  assert.deepEqual(codes, [0, 0, 0, 0]);
  assert.equal(common.loadState(root).n, 80);
});

test("3回失敗: 複数が止まっているときは、質問に書いたタスクだけを再開する", () => {
  const root = project();
  const file = path.join(root, ".ai-dev/state.json");
  const st = h.state(root);
  for (const id of [A, B]) Object.assign(st.features["001-login"].tdd[id], { stuck: true, fails: 3 });
  fs.writeFileSync(file, JSON.stringify(st));
  const reply = (question) => {
    const ti = { questions: [{ question, header: "再開", options: [] }], answers: { [question]: "続ける" } };
    return h.hook(root, "post-tool.js", { tool_name: "AskUserQuestion", tool_input: ti, tool_response: ti });
  };
  assert.match(reply("[retry:001] どうしますか").context, /どれのことか分からない/);
  assert.equal(entry(root, B).stuck, true);
  reply(`[retry:001] ${B} をどうしますか`);
  assert.equal(entry(root, B).stuck, false);
  assert.equal(entry(root, A).stuck, true);
});

test("max_parallel: 数でない・1以下は並べない", () => {
  for (const [v, n] of [[3, 3], ["2", 2], [1, 1], [0, 1], ["x", 1], [undefined, 1]]) assert.equal(lanes.limit({ max_parallel: v }), n);
});
