// 柵の抜け道・品質・環境の直しのテスト（シェルでの成果物の書きかえ、config.json、シンボリックリンク、
// git の書き方、DB の読み取り、MCP・REPL、工程の外のコード編集、TDD の例外、conftest.py、カバレッジ、
// 独自のテストの置き場所、worktree・Git Bash のパス、state.json の保存、自由記述の答え、リスク）。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn, spawnSync } = require("child_process");
const h = require("./helpers");

const c = require("../scripts/lib/common");
const tdd = require("../scripts/lib/tdd");
const review = require("../scripts/lib/review");

// 準備済みのプロジェクトに、機能 001-login を作る。
function newFeature() {
  const root = h.makeProject();
  assert.equal(h.node(root, "state.js", ["new", "login"]).code, 0);
  return root;
}

// ツールと入力を pre-tool.js に通す。
const pre = (root, tool, toolInput, extra = {}) => h.hook(root, "pre-tool.js", { tool_name: tool, tool_input: toolInput, ...extra });
// コマンドが止められたかを返す。
const bash = (root, command, tool = "Bash") => pre(root, tool, { command }).denied;

// 環境変数を一時的に変えて動かす。
function withEnv(vars, fn) {
  const old = {};
  for (const k of Object.keys(vars)) {
    old[k] = process.env[k];
    if (vars[k] === undefined) delete process.env[k];
    else process.env[k] = vars[k];
  }
  try {
    return fn();
  } finally {
    for (const k of Object.keys(old)) {
      if (old[k] === undefined) delete process.env[k];
      else process.env[k] = old[k];
    }
  }
}

// ---------------------------------------------------------------------------
// 1 シェルでの specs/・PATH.md・.ai-dev/ の書きかえ

test("シェル: specs/・PATH.md・.ai-dev/ を書きかえる書き方を止める", () => {
  const root = newFeature();
  for (const [cmd, tool] of [
    ["cat > specs/001-login/request.md <<'EOF'\nx\nEOF", "Bash"],
    ["echo x >> specs/001-login/request.md", "Bash"],
    ["sed -i s/a/b/ specs/001-login/spec.md", "Bash"],
    ["cp /tmp/x.md specs/001-login/plan.md", "Bash"],
    ["rm -rf specs", "Bash"],
    ["cd specs/001-login && echo x > tasks.md", "Bash"],
    ["git checkout HEAD~3 -- specs/001-login/spec.md", "Bash"],
    ["git restore --source HEAD~1 specs/001-login/ui.md", "Bash"],
    ["echo x > PATH.md", "Bash"],
    ["Set-Content specs\\001-login\\review.md 'x'", "PowerShell"],
    ["node -e \"require('fs').writeFileSync('specs/001-login/plan-verdict.md','判定: 合格')\"", "Bash"],
    ["cd .ai-dev && node -e \"require('fs').writeFileSync('state.json','{}')\"", "Bash"],
    ["echo '{}' > .ai-dev/helper.js", "Bash"],
    ["ln -s specs/001-login s", "Bash"],
    ["git clean -fdx", "Bash"],
    ["rm -rf ./*", "Bash"],
  ]) {
    assert.equal(bash(root, cmd, tool), true, cmd);
  }
});

test("シェル: 文字列を分けても、コマンドの中のコードでのファイルの書きかえは止める", () => {
  const root = newFeature();
  for (const cmd of [
    "node -e \"const f=require('fs');f.writeFileSync('sp'+'ecs/001-login/spec.md','x')\"",
    "python -c \"open('sp'+'ecs/a.md','w').write('x')\"",
    "python3 - <<'EOF'\nimport shutil\nshutil.copy('a','b')\nEOF",
    "echo \"require('fs').unlinkSync('x')\" | node",
  ]) {
    assert.equal(bash(root, cmd), true, cmd);
  }
});

test("シェル: 読むだけ・ai-dev の scripts・ふつうの開発の操作は止めない", () => {
  const root = newFeature();
  for (const cmd of [
    "cat specs/001-login/request.md",
    "git add specs/001-login && git commit -m \"approve(001): request > spec の説明\"",
    "git diff main -- specs/",
    "node .ai-dev/fake-test.js 2>&1",
    "npm test > /dev/null 2>&1",
    "node \"/x/scripts/state.js\" note --done \"specs/ の > を直した\" --next \"rm -rf の確認\"",
    "node \"/x/scripts/tdd.js\" back --reason \"テストの > が逆だった\"",
    "node -e \"console.log(1+1)\"",
    "echo x > src/a.txt",
    "cat .ai-dev/config.json",
  ]) {
    assert.equal(bash(root, cmd), false, cmd);
  }
});

test(".ai-dev/ の中には編集ツールでもファイルを置けない（スクリプトを置いて動かす抜け道）", () => {
  const root = newFeature();
  const r = pre(root, "Write", { file_path: path.join(root, ".ai-dev", "helper.js"), content: "require('fs').writeFileSync('.ai-dev/state.json','{}')" });
  assert.equal(r.denied, true);
  assert.equal(pre(root, "Write", { file_path: path.join(root, ".AI-DEV", "x.js"), content: "" }).denied, true, "大文字でも");
});

// ---------------------------------------------------------------------------
// 2 config.json

test("config.json: 準備のあとは、編集ツールでもシェルでも変えられない（test_command の偽装）", () => {
  const root = h.makeProject();
  const file = path.join(root, ".ai-dev", "config.json");
  const cfg = JSON.parse(fs.readFileSync(file, "utf8"));
  const fake = JSON.stringify({ ...cfg, test_command: 'node -e "process.exit(0)"' });
  assert.equal(pre(root, "Write", { file_path: file, content: fake }).denied, true);
  assert.equal(pre(root, "Edit", { file_path: file, old_string: '"coverage_min": 80', new_string: '"coverage_min": 0' }).denied, true);
  assert.equal(bash(root, "sed -i 's/coverage_min/x/' .ai-dev/config.json"), true);
  assert.equal(bash(root, "node -e \"require('fs').writeFileSync('.ai-dev/config.json','{}')\""), true);
  assert.equal(bash(root, "Set-Content .ai-dev\\config.json '{}'", "PowerShell"), true);
});

// ---------------------------------------------------------------------------
// 3 シンボリックリンク・git の書き方・DB・MCP・REPL・hooks.json

// シンボリックリンクを作る。作れない環境なら false。
function tryLink(target, link, type) {
  try {
    fs.symlinkSync(target, link, type);
    return true;
  } catch {
    return false; // 権限がなくてリンクを作れない環境
  }
}

test("シンボリックリンク: 別名経由の .ai-dev/・specs/・.env も止める", (t) => {
  const root = newFeature();
  if (!tryLink(path.join(root, ".ai-dev"), path.join(root, "aidev-link"), "junction")) return t.skip("リンクを作れない環境");
  assert.equal(pre(root, "Write", { file_path: path.join(root, "aidev-link", "helper.js"), content: "" }).denied, true);
  assert.equal(pre(root, "Write", { file_path: path.join(root, "aidev-link", "state.json"), content: "{}" }).denied, true);
  assert.ok(tryLink(path.join(root, "specs"), path.join(root, "sp"), "junction"));
  assert.equal(pre(root, "Write", { file_path: path.join(root, "sp", "001-login", "trace.md"), content: "x" }).denied, true);
  assert.equal(bash(root, "echo x > sp/001-login/request.md"), true);
  fs.writeFileSync(path.join(root, ".env"), "SECRET=1");
  if (tryLink(path.join(root, ".env"), path.join(root, "settings.txt"), "file")) {
    assert.equal(pre(root, "Read", { file_path: path.join(root, "settings.txt") }).denied, true);
    assert.equal(bash(root, "cat settings.txt"), true);
  }
});

test("git: --git-dir・--work-tree・-C.・引用符のサブコマンド・別名でも push を止める", () => {
  const root = h.makeProject({ setup: false });
  for (const cmd of [
    "git --git-dir .git push",
    "git --work-tree . push origin x",
    "git --git-dir=.git --work-tree=. push",
    "git -C. push",
    "git 'push' origin x",
    'git "push"',
    'g"i"t push',
    "git -c alias.p=push p",
    "git config alias.p push",
    "git --git-dir .git rebase -i main",
  ]) {
    assert.equal(bash(root, cmd), true, cmd);
  }
  for (const cmd of ["git status", "git -C . log --oneline", "git --no-pager diff", "git config user.name"]) {
    assert.equal(bash(root, cmd), false, cmd);
  }
});

test("本物の DB: シェルで読むこと（cat・コピー・sqlite3 .dump）も止める", () => {
  const root = h.makeProject({ setup: false });
  fs.mkdirSync(path.join(root, ".ai-dev"), { recursive: true });
  fs.writeFileSync(path.join(root, ".ai-dev", "config.json"), JSON.stringify({ fences: { real_db: ["data/app.db"] } }));
  for (const cmd of ["cat data/app.db", "cp data/app.db /tmp/copy.db", "strings data/app.db | head", 'sqlite3 data/app.db ".dump"']) {
    assert.equal(bash(root, cmd), true, cmd);
  }
  assert.equal(bash(root, "ls data"), false);
});

test("MCP: push・マージとファイルの書きかえは止め、許可した道具と読むだけの道具は通す", () => {
  const root = newFeature();
  assert.equal(pre(root, "mcp__github__merge_pull_request", { pull_number: 1 }).denied, true);
  assert.equal(pre(root, "mcp__github__push_files", { branch: "main" }).denied, true);
  assert.equal(pre(root, "mcp__filesystem__write_file", { path: path.join(root, "src/a.js"), content: "" }).denied, true);
  assert.equal(pre(root, "mcp__github__create_branch", { branch: "x" }).denied, true);
  assert.equal(pre(root, "mcp__filesystem__read_file", { path: path.join(root, ".env") }).denied, true, "秘密のファイル");
  assert.equal(pre(root, "mcp__github__create_issue", { title: "x" }).denied, false);
  assert.equal(pre(root, "mcp__filesystem__read_file", { path: path.join(root, "src/a.js") }).denied, false);
  // 人が許可した道具は通す（config.json は人が直す）
  const file = path.join(root, ".ai-dev", "config.json");
  const cfg = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.writeFileSync(file, JSON.stringify({ ...cfg, fences: { allowed_mcp: ["mcp__filesystem__*"] } }));
  assert.equal(pre(root, "mcp__filesystem__write_file", { path: path.join(root, "docs/a.md"), content: "" }).denied, false);
  // ai-dev を使っていないプロジェクトでも、マージは止める
  const plain = h.makeProject({ setup: false });
  assert.equal(pre(plain, "mcp__github__merge_pull_request", {}).denied, true);
  assert.equal(pre(plain, "mcp__filesystem__write_file", { path: path.join(plain, "a.txt") }).denied, false);
});

test("REPL: 中身のコードは、コマンドと同じ柵を通る", () => {
  const root = newFeature();
  assert.equal(pre(root, "REPL", { code: "require('fs').writeFileSync('specs/001-login/spec.md','x')" }).denied, true);
  assert.equal(pre(root, "REPL", { code: "await bash('git push origin main')" }).denied, true);
  assert.equal(pre(root, "REPL", { code: "console.log(1 + 1)" }).denied, false);
});

test("hooks.json: 公式の形にない description がなく、REPL と MCP の道具も見る", () => {
  const j = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "hooks", "hooks.json"), "utf8"));
  assert.deepEqual(Object.keys(j), ["hooks"]);
  const m = new RegExp(`^(?:${j.hooks.PreToolUse[0].matcher})$`);
  for (const t of ["REPL", "mcp__github__merge_pull_request", "Bash", "Edit"]) assert.ok(m.test(t), t);
});

// ---------------------------------------------------------------------------
// 4 工程の外のコード編集・TDD の例外・conftest.py

test("工程の外: 作業中の機能が実装の工程（作業中）でなければ、製品コードもテストも書けない", () => {
  const root = newFeature();
  const w = (p) => pre(root, "Write", { file_path: path.join(root, p), content: "x" }).denied;
  assert.equal(w("src/app.js"), true);
  assert.equal(w("tests/app.test.js"), true);
  assert.equal(w("docs/memo.md"), false);
  // 作業中の機能がない（完了した）ときは止めない
  const st = h.state(root);
  st.features["001-login"].status = "done";
  c.saveState(root, st);
  assert.equal(w("src/app.js"), false);
});

test("工程の外: 実装の工程でも、一時中断中はコードを書けない", () => {
  const root = h.projectInImplement();
  const st = h.state(root);
  st.features["001-login"].status = "paused";
  c.saveState(root, st);
  assert.equal(pre(root, "Write", { file_path: path.join(root, "src/a.txt"), content: "x" }).denied, true);
});

test("TDD の例外（back・reset-base・免除）は review-checks.md に警告として載る", () => {
  const f = {
    tdd: {
      "001-T-01": { step: "done", history: [{ event: "start" }, { event: "red" }, { event: "green" }, { event: "back", reason: "期待値が逆", at: "2026-12-01T10:00:00Z" }, { event: "red-after-back", tests: ["tests/a.test.js"] }, { event: "green" }, { event: "refactor" }] },
      "001-T-02": { step: "done", history: [{ event: "start" }, { event: "red-waived", reason: "調べるだけ", tests: ["tests/b.test.js"] }, { event: "reset-base", reason: "整形", files: ["src/b.js"] }] },
      "001-T-03": { step: "done", history: [{ event: "start" }, { event: "red" }, { event: "green" }, { event: "refactor" }] },
    },
  };
  const ex = tdd.exceptions(f);
  assert.deepEqual(ex.map((x) => `${x.task}:${x.event}`), ["001-T-01:back", "001-T-01:red-after-back", "001-T-02:red-waived", "001-T-02:reset-base"]);
  const md = review.renderChecksMd("001-x", "abc", { info: [], errors: [], warnings: [], acs: [], exceptions: ex });
  assert.match(md, /## TDD の例外の記録/);
  assert.match(md, /\| 001-T-01 \| red に戻した（back） \| 期待値が逆 \|/);
  assert.match(md, /src\/b\.js/);
  assert.doesNotMatch(md, /001-T-03/);
});

test("conftest.py: テストとして数え、tasks.md に書いたタスクの red でだけ直せる", () => {
  assert.equal(tdd.isTestFile("tests/conftest.py"), true);
  assert.equal(tdd.isTestFile("conftest.py"), true);
  // 書いていないタスク（001-T-01）の red では直せない
  const root = h.projectInImplement();
  assert.equal(h.node(root, "tdd.js", ["start", "001-T-01"]).code, 0);
  const w = (r, p) => pre(r, "Write", { file_path: path.join(r, p), content: "x" });
  const r1 = w(root, "tests/conftest.py");
  assert.equal(r1.denied, true);
  assert.match(r1.reason, /テストの土台/);
  // 書いたタスクの red では直せる
  const root2 = h.projectInImplement("\n| 001-T-03 | 土台 | 001-AC-01-01 | 001-SPEC-01 | tests/conftest.py | なし |");
  assert.equal(h.node(root2, "tdd.js", ["start", "001-T-03"]).code, 0);
  assert.equal(w(root2, "tests/conftest.py").denied, false);
});

// ---------------------------------------------------------------------------
// 5 カバレッジ・独自のテストの置き場所・worktree・Git Bash のパス

test("カバレッジ: 出力が長くても、全文から読み取る", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-dev-cov-"));
  const script = path.join(dir, "cov.js");
  fs.writeFileSync(script, "console.log('All files | 91.5 | 80 | 90 | 91.5 |');for(let i=0;i<200;i++)console.log('file'+i+'.js | 100 | 100 | 100 | 100 |');\n");
  const r = tdd.runCommand(dir, `"${process.execPath}" cov.js`);
  assert.equal(r.code, 0);
  assert.equal(review.parseCoverage(r.tail), null, "最後の 30 行には無い");
  assert.equal(review.parseCoverage(r.out), 91.5);
});

test("AC とテストの対応: tasks.md の「テストのファイル」に書いた独自の場所のテストも数える", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-dev-extra-"));
  h.git(root, "init", "-q");
  const dir = path.join(root, "specs", "001-x");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "requirements.md"),
    "<!-- EDIT:acceptance -->\n| ID | 対象REQ | 種別 | Given | When | Then | 確認方法 | 出どころ |\n| --- | --- | --- | --- | --- | --- | --- | --- |\n| 001-AC-01-01 | 001-REQ-01 | 正常系 | a | b | c | 自動テスト | |\n<!-- /EDIT:acceptance -->\n",
  );
  fs.writeFileSync(
    path.join(dir, "tasks.md"),
    "<!-- EDIT:tasks -->\n| ID | やること | 対象AC | 対象SPEC | テストのファイル | 先に終わらせるタスク |\n| --- | --- | --- | --- | --- | --- |\n| 001-T-01 | x | 001-AC-01-01 | | checks/login_check.js | なし |\n<!-- /EDIT:tasks -->\n",
  );
  fs.mkdirSync(path.join(root, "checks"));
  fs.writeFileSync(path.join(root, "checks", "login_check.js"), "// 001-AC-01-01\n");
  const acs = review.acsWithTests(root, "001-x", { tdd: { "001-T-01": { step: "done", history: [] } } });
  assert.deepEqual(acs[0].tests, ["checks/login_check.js"]);
});

test("worktree: 作業の場所からさかのぼるのが先。state.json は本体のものを使う", () => {
  const main = h.makeProject();
  const wt = path.join(main, ".claude", "worktrees", "agent-1");
  fs.mkdirSync(path.join(wt, ".ai-dev"), { recursive: true });
  fs.writeFileSync(path.join(wt, ".ai-dev", "config.json"), "{}");
  fs.mkdirSync(path.join(wt, "src"), { recursive: true });
  withEnv({ CLAUDE_PROJECT_DIR: main }, () => {
    assert.equal(c.norm(c.findProjectRoot(path.join(wt, "src"))), c.norm(wt));
    assert.equal(c.norm(c.paths(wt).state), c.norm(path.join(main, ".ai-dev", "state.json")), "worktree には state.json がないので本体のもの");
    // .ai-dev のない場所からは CLAUDE_PROJECT_DIR に戻る
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "ai-dev-out-"));
    assert.equal(c.norm(c.findProjectRoot(outside)), c.norm(main));
  });
  withEnv({ CLAUDE_PROJECT_DIR: undefined }, () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "ai-dev-out-"));
    assert.equal(c.findProjectRoot(outside), null);
  });
});

test("Git Bash のパス（/c/…）を C:/… に直す。除外の判定は大文字と小文字を区別しない", () => {
  assert.equal(tdd.isIgnored("SPECS/001-x/spec.md"), true);
  assert.equal(tdd.isIgnored(".AI-DEV/config.json"), true);
  if (process.platform !== "win32") return;
  assert.equal(c.fromMsys("/c/dev/x"), "C:/dev/x");
  assert.equal(c.fromMsys("/cygdrive/d/a"), "D:/a");
  assert.equal(c.fromMsys("/c"), "C:/");
  assert.equal(c.fromMsys("/usr/bin"), "/usr/bin");
  assert.equal(c.norm("/c/dev/x"), c.norm("C:\\dev\\x"));
  const root = newFeature();
  const msys = "/" + root[0].toLowerCase() + root.slice(2).replace(/\\/g, "/");
  assert.equal(pre(root, "Write", { file_path: `${msys}/.ai-dev/state.json`, content: "{}" }).denied, true);
  assert.equal(pre(root, "Write", { file_path: `${msys}/src/a.js`, content: "x" }).denied, true, "要望書の工程なので、Git Bash の書き方でも製品コードは書けない");
});

// ---------------------------------------------------------------------------
// 6 state.json の保存・自由記述の答え・リスク

test("state.json: 一時ファイルから置きかえる。同時に書いても壊れない", async () => {
  const root = h.makeProject();
  const common = path.join(__dirname, "..", "scripts", "lib", "common.js").replace(/\\/g, "/");
  const code = `const c=require(${JSON.stringify(common)});for(let i=0;i<30;i++){const s=c.loadState(process.argv[1]);s.n=(s.n||0)+1;s.pad='x'.repeat(20000);c.saveState(process.argv[1],s);}`;
  const runs = Array.from({ length: 6 }, () => new Promise((resolve) => {
    const p = spawn(process.execPath, ["-e", code, root], { stdio: "ignore" });
    p.on("close", resolve);
  }));
  const codes = await Promise.all(runs);
  assert.deepEqual(codes, [0, 0, 0, 0, 0, 0]);
  const st = h.state(root);
  assert.equal(typeof st.n, "number");
  assert.deepEqual(fs.readdirSync(path.join(root, ".ai-dev")).filter((f) => f.endsWith(".tmp")), [], "一時ファイルが残らない");
});

test("自由記述の答え: 答えが文章で返っても、\"質問\"=\"答え\" の形なら記録する", () => {
  const root = newFeature();
  h.fillRequest(root, "001");
  const question = "[approve:001:request] テスト";
  const ti = { questions: [{ question, header: "承認", options: [], multiSelect: false }] };
  const r = h.hook(root, "post-tool.js", { tool_name: "AskUserQuestion", tool_input: ti, tool_response: `User has answered your questions: "${question}"="承認". You can now continue.` });
  assert.match(r.context || "", /承認/);
  assert.ok(h.state(root).features["001-login"].approved.includes("request"));
  // "質問"="答え" の形でない文章は、答えとみなさない
  const root2 = newFeature();
  h.hook(root2, "post-tool.js", { tool_name: "AskUserQuestion", tool_input: ti, tool_response: { response: "承認" } });
  assert.deepEqual(h.state(root2).features["001-login"].approved, []);
  // 複数選択（配列）でも読む
  const root3 = newFeature();
  h.fillRequest(root3, "001");
  h.hook(root3, "post-tool.js", { tool_name: "AskUserQuestion", tool_input: ti, tool_response: { answers: { [question]: ["承認"] } } });
  assert.ok(h.state(root3).features["001-login"].approved.includes("request"));
});

test("リスク: .ai-dev/config.json の変更は高リスク", () => {
  const root = h.makeProject();
  h.git(root, "switch", "-q", "-c", "main");
  h.git(root, "switch", "-q", "-c", "feature/x");
  h.git(root, "add", ".ai-dev/config.json");
  h.git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "config");
  const r = require("../scripts/lib/risk").assess(root, "001-x", {}, "review");
  assert.equal(r.level, "high");
  assert.ok(r.reasons.some((x) => /\.ai-dev\/config\.json/.test(x)), r.reasons.join("\n"));
});

test("準備: 人へのお願い（Branch Protection・MCP・config.json）を伝え、deny に config.json を足す", () => {
  const root = h.makeProject({ setup: false });
  const r = h.node(root, "setup.js", ["apply"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Branch Protection/);
  assert.match(r.out, /allowed_mcp/);
  const settings = JSON.parse(h.read(root, ".claude/settings.json"));
  assert.ok(settings.permissions.deny.includes("Edit(./.ai-dev/config.json)"));
  assert.equal(spawnSync("git", ["check-ignore", "-q", ".ai-dev/state.json"], { cwd: root }).status, 0);
});
