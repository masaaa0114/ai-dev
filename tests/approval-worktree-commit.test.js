// 機能テスト仕様書（docs/test-spec.md）の B-02〜B-04・B-08・B-11〜B-14、G-11・G-12、J-08。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const h = require("./helpers");

// state.json の 001-login の記録を返す。
const feature = (root) => h.state(root).features["001-login"];
// パスの区切りを / にそろえる。
const slash = (p) => p.replace(/\\/g, "/");

// 準備済みのプロジェクトに、機能 001-login を作る。
function newFeature() {
  const root = h.makeProject();
  assert.equal(h.node(root, "state.js", ["new", "login"]).code, 0);
  return root;
}

// ---------------------------------------------------------------------------
// 答えの読み取り

test("答え: 「承認」とはっきり答えたときだけ、承認として記録する", () => {
  for (const a of ["承認", " 承認 ", "承認。", "承認！", "承認します", "承認する", "承認です", "承認でお願いします", "承認（推奨）", "承認 (Recommended)"]) {
    const root = newFeature();
    h.answer(root, "001", "request", a);
    assert.deepEqual(feature(root).approved, ["request"], a);
  }
});

test("答え: 打ち消し・条件つき・別の言葉は、承認とみなさず状態を変えない", () => {
  const root = newFeature();
  for (const a of ["承認しない", "承認しません", "承認できません", "承認できない", "承認はしない", "承認不可", "承認待ち", "承認しますが、名前を直して", "承認（ただし名前を直す）", "承認する前に質問があります", "未承認", "OK", "はい", "approve", ""]) {
    const r = h.answer(root, "001", "request", a);
    assert.deepEqual(feature(root).approved, [], a);
    assert.equal(feature(root).phase, "request", a);
    assert.equal(feature(root).status, "in_progress", a);
    assert.match(r.context, /状態は変えていません/, a);
  }
});

test("答え: 差し戻し・中断も、打ち消しなら状態を変えない。理由つきの答えは受け付ける", () => {
  const start = () => {
    const root = newFeature();
    h.answer(root, "001", "request", "承認");
    h.node(root, "state.js", ["start"]);
    return root;
  };
  const root = start();
  for (const a of ["差し戻さない", "差し戻ししない", "差し戻しはしない", "却下しない", "戻さない", "中断しない", "一時中断しません"]) {
    h.answer(root, "001", "requirements", a);
    assert.equal(feature(root).phase, "requirements", a);
    assert.equal(feature(root).status, "in_progress", a);
  }
  for (const a of ["差し戻し", "差戻し", "差し戻す", "戻す", "却下", "reject", "差し戻し。条件が足りない"]) {
    const r = start();
    h.answer(r, "001", "requirements", a);
    assert.equal(feature(r).phase, "request", a);
  }
  const p = start();
  h.answer(p, "001", "requirements", "ちゅうだん");
  assert.equal(feature(p).status, "paused");
});

test("答え: UI設計でも「承認しない」は承認にならない", () => {
  const root = newFeature();
  h.answer(root, "001", "request", "承認");
  h.node(root, "state.js", ["start"]);
  h.node(root, "state.js", ["advance"]);
  assert.equal(h.node(root, "state.js", ["ui", "start"]).code, 0);
  h.answer(root, "001", "ui", "承認しない");
  assert.equal(feature(root).ui.status, "in_progress");
});

// ---------------------------------------------------------------------------
// 別の作業場所（worktree）

const PROTECTED = [".ai-dev/state.json", ".ai-dev/config.json", ".ai-dev/templates/spec.md", "PATH.md", "specs/001-login/request.md", "specs/001-login/trace.md", "specs/001-login/plan-verdict.md", ".claude/settings.json", "src/a.js"];

// 本体と、本物の git worktree（dir: 作る場所）を用意する。
function withWorktree(dir) {
  const main = newFeature();
  h.git(main, "add", "-A");
  h.git(main, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "setup");
  const wt = dir(main);
  const r = h.git(main, "worktree", "add", "-q", wt, "-b", "w1");
  assert.equal(r.status, 0, r.stderr);
  return { main, wt };
}
// 本体の中（.claude/worktrees/）に worktree を作る。
const nested = () => withWorktree((main) => path.join(main, ".claude", "worktrees", "w1"));
// 本体の外（一時フォルダ）に worktree を作る。
const sibling = () => withWorktree(() => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ai-dev-wt-")), "w1"));
// cwd を指定して pre-tool.js を動かす。
const pre = (main, cwd, tool, tool_input, extra = {}) => h.hook(main, "pre-tool.js", { cwd, tool_name: tool, tool_input, ...extra });

for (const [label, make] of [["本体の中", nested], ["本体の外", sibling]]) {
  test(`worktree（${label}）: 編集ツールで本体のファイルを書けない`, () => {
    const { main, wt } = make();
    for (const f of PROTECTED) {
      assert.equal(pre(main, wt, "Write", { file_path: path.join(main, f), content: "x" }).denied, true, f);
      assert.equal(pre(main, wt, "Write", { file_path: path.relative(wt, path.join(main, f)), content: "x" }).denied, true, `相対 ${f}`);
    }
    assert.equal(pre(main, wt, "Edit", { file_path: path.join(main, "specs/001-login/request.md"), old_string: "a", new_string: "b" }).denied, true);
    assert.equal(pre(main, wt, "NotebookEdit", { notebook_path: path.join(main, "src/a.ipynb"), new_source: "x" }).denied, true);
    // 確認役でも、本体の判定ファイルは書けない
    assert.equal(pre(main, wt, "Write", { file_path: path.join(main, "specs/001-login/plan-verdict.md"), content: "判定: 合格" }, { agent_id: "a", agent_type: "ai-dev:plan-check" }).denied, true);
  });

  test(`worktree（${label}）: シェルで本体の成果物・設定を書けない`, () => {
    const { main, wt } = make();
    const m = slash(main);
    for (const cmd of [
      `echo x > ${m}/specs/001-login/request.md`,
      `cp a.md "${m}/specs/001-login/spec.md"`,
      `rm -rf ${m}/specs`,
      `rm -rf ${m}`,
      `echo x > ${m}/PATH.md`,
      `echo x > ${m}/.ai-dev/config.json`,
      `echo x > ${m}/.claude/settings.json`,
      `echo x > ${m}/.git/hooks/pre-commit`,
    ]) {
      assert.equal(pre(main, wt, "Bash", { command: cmd }).denied, true, cmd);
    }
  });

  test(`worktree（${label}）: 本体を読むこと・自分の作業場所と外のメモに書くことは止めない`, () => {
    const { main, wt } = make();
    assert.equal(pre(main, wt, "Read", { file_path: path.join(main, "specs/001-login/request.md") }).denied, false);
    assert.equal(pre(main, wt, "Bash", { command: `cat ${slash(main)}/specs/001-login/request.md` }).denied, false);
    assert.equal(pre(main, wt, "Bash", { command: "echo x > src/a.txt" }).denied, false);
    assert.equal(pre(main, wt, "Write", { file_path: path.join(wt, "docs/memo.md"), content: "x" }).denied, false);
    assert.equal(pre(main, wt, "Write", { file_path: path.join(os.tmpdir(), "ai-dev-memo.md"), content: "x" }).denied, false);
  });
}

test("worktree: ほかの作業場所のファイルも書けない", () => {
  const { main, wt } = nested();
  const other = path.join(main, ".claude", "worktrees", "w2");
  assert.equal(h.git(main, "worktree", "add", "-q", other, "-b", "w2").status, 0);
  assert.equal(pre(main, wt, "Write", { file_path: path.join(other, "src/a.js"), content: "x" }).denied, true);
});

// ---------------------------------------------------------------------------
// コミットの失敗

const TEST_BODY = "// 001-AC-01-01 001-AC-01-02 001-AC-01-03 001-SPEC-01\n";
// tdd.js を動かす。
const tdd = (root, ...a) => h.node(root, "tdd.js", a);
// タスク 001-T-01 の TDD の記録を返す。
const entry = (root) => feature(root).tdd["001-T-01"];
// ファイルを書く（フォルダがなければ作る）。
const write = (root, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
};
// pre-commit フックの場所を返す。
const hookFile = (root) => path.join(root, ".git/hooks/pre-commit");
// 失敗する pre-commit フックを置いて、コミットできない状態にする。
const breakCommit = (root, message = "きまり違反") => {
  fs.mkdirSync(path.dirname(hookFile(root)), { recursive: true });
  fs.writeFileSync(hookFile(root), `#!/bin/sh\n${message ? `echo "${message}" >&2\n` : ""}exit 1\n`, { mode: 0o755 });
};
// pre-commit フックを消して、コミットできる状態に戻す。
const fixCommit = (root) => fs.unlinkSync(hookFile(root));

// コミットに失敗したら段階も記録も変わらず、直せば同じ命令で進める。
function stopsThenPasses(root, args, stay, next) {
  const before = JSON.stringify(entry(root));
  const head = h.git(root, "rev-parse", "HEAD").stdout;
  breakCommit(root);
  for (let i = 0; i < 3; i++) {
    const ng = tdd(root, ...args);
    assert.equal(ng.code, 1, `${args}: ${ng.out}`);
    assert.match(ng.err, /コミットできませんでした/);
    assert.match(ng.err, /きまり違反/);
  }
  assert.equal(entry(root).step, stay);
  assert.equal(JSON.stringify(entry(root)), before, "記録も失敗の回数も変えない");
  assert.equal(h.git(root, "rev-parse", "HEAD").stdout, head);
  fixCommit(root);
  const ok = tdd(root, ...args);
  assert.equal(ok.code, 0, ok.err);
  assert.equal(entry(root).step, next);
  assert.notEqual(h.git(root, "rev-parse", "HEAD").stdout, head);
}

test("コミットに失敗したら、red・green・refactor・back 後の red のどれも先へ進まない", () => {
  const root = h.projectInImplement();
  tdd(root, "start", "001-T-01");
  write(root, "tests/a.test.js", TEST_BODY);
  stopsThenPasses(root, ["red"], "red", "green");
  write(root, "src/a.txt", "ok");
  stopsThenPasses(root, ["green"], "green", "refactor");
  assert.equal(tdd(root, "back", "--reason", "テストを直す").code, 0);
  write(root, "tests/a.test.js", TEST_BODY + "// 直した\n");
  stopsThenPasses(root, ["red"], "red", "green");
  assert.equal(tdd(root, "green").code, 0);
  stopsThenPasses(root, ["refactor"], "refactor", "done");
});

test("コミットに失敗したら、red の免除も先へ進まない", () => {
  const root = h.projectInImplement();
  write(root, "src/a.txt", "もうある");
  h.git(root, "add", "-A");
  h.git(root, "-c", "user.name=t", "-c", "user.email=t@e.com", "commit", "-qm", "pre");
  tdd(root, "start", "001-T-01");
  write(root, "tests/a.test.js", TEST_BODY);
  stopsThenPasses(root, ["red", "--waive", "既存の検査だけ"], "red", "green");
});

test("コミットの失敗: 理由が出ないとき・「nothing to commit」と出るとき・git add の失敗でも止まる", () => {
  const root = h.projectInImplement();
  tdd(root, "start", "001-T-01");
  write(root, "tests/a.test.js", TEST_BODY);
  for (const message of ["", "nothing to commit"]) {
    breakCommit(root, message);
    assert.equal(tdd(root, "red").code, 1, message);
    assert.equal(entry(root).step, "red", message);
  }
  fixCommit(root);
  const lock = path.join(root, ".git/index.lock");
  fs.writeFileSync(lock, "");
  const ng = tdd(root, "red");
  assert.equal(ng.code, 1);
  assert.match(ng.err, /index\.lock/);
  assert.equal(entry(root).step, "red");
  fs.unlinkSync(lock);
  assert.equal(tdd(root, "red").code, 0);
});
