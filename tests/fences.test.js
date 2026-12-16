// どのプロジェクトでも必ず効く柵（lib/fences.js）のテスト。
// 柵1つごとに、4つを確かめる（③8）:
//   1 止めるべき操作を、止める
//   2 止めなくてよい操作を、止めない
//   3 書き方を変えてすり抜けようとしても、止める
//   4 柵がこわれたときは、通さずに止まる
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const h = require("./helpers");

const PRE_TOOL = path.join(__dirname, "..", "scripts", "hooks", "pre-tool.js");

// .ai-dev/ のないプロジェクト（共通の柵だけが効く）。fences を渡すと config.json に書く。
function project(fences) {
  const root = h.makeProject({ setup: false });
  if (fences) {
    fs.mkdirSync(path.join(root, ".ai-dev"), { recursive: true });
    fs.writeFileSync(path.join(root, ".ai-dev", "config.json"), JSON.stringify({ fences }));
  }
  return root;
}

// pre-tool.js に、標準入力をそのまま渡して動かす。
function raw(root, stdin) {
  const r = spawnSync(process.execPath, [PRE_TOOL], {
    cwd: root,
    encoding: "utf8",
    input: stdin,
    env: { ...process.env, CLAUDE_PROJECT_DIR: root },
  });
  const out = r.stdout ? JSON.parse(r.stdout) : null;
  const o = out && out.hookSpecificOutput;
  return { code: r.status, denied: !!(o && o.permissionDecision === "deny"), reason: (o && o.permissionDecisionReason) || "" };
}

// ツールと入力を JSON にして pre-tool.js を動かす。
function run(root, tool, toolInput, extra = {}) {
  return raw(root, JSON.stringify({ cwd: root, tool_name: tool, tool_input: toolInput, ...extra }));
}

// Bash（または PowerShell）のコマンドを pre-tool.js に通す。
const bash = (root, command, tool = "Bash") => run(root, tool, { command });
// コマンドが止められたかを返す。
const denied = (root, command, tool) => bash(root, command, tool).denied;

// 設定ファイルを壊したプロジェクトで、同じ操作が止まることを確かめる（4 柵がこわれたとき）。
function brokenConfigBlocks(tool, toolInput) {
  const root = project();
  fs.mkdirSync(path.join(root, ".ai-dev"), { recursive: true });
  fs.writeFileSync(path.join(root, ".ai-dev", "config.json"), "{ こわれた設定");
  const r = run(root, tool, toolInput);
  assert.equal(r.denied, true);
  assert.match(r.reason, /エラー/);
}

// ---------------------------------------------------------------------------
// A. しくみの直し

test("こわれたら止まる: 入力が JSON でないとき", () => {
  const root = project();
  assert.equal(raw(root, "これは JSON ではない").denied, true);
});

test("こわれたら止まる: 入力が空のとき・ツール名がないとき", () => {
  const root = project();
  assert.equal(raw(root, "").denied, true);
  assert.equal(raw(root, JSON.stringify({ cwd: root, tool_input: { command: "ls" } })).denied, true);
});

test("こわれたら止まる: 設定ファイルが壊れていても、普通の操作まで通さない", () => {
  brokenConfigBlocks("Bash", { command: "ls" });
});

test("こわれたら止まる: エラーの記録が残る", () => {
  const root = project();
  fs.mkdirSync(path.join(root, ".ai-dev"), { recursive: true });
  fs.writeFileSync(path.join(root, ".ai-dev", "config.json"), "{ こわれた設定");
  run(root, "Bash", { command: "ls" });
  assert.ok(fs.existsSync(path.join(root, ".ai-dev", "hook-errors.log")));
});

test("時間切れ・起動の失敗でも止まる設定になっている（hooks.json）", () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "hooks", "hooks.json"), "utf8"));
  const pre = cfg.hooks.PreToolUse[0];
  assert.equal(pre.hooks[0].onFailure, "block");
  assert.ok(pre.hooks[0].timeout > 0 && pre.hooks[0].timeout <= 60);
  for (const t of ["Bash", "PowerShell", "Edit", "Write", "MultiEdit", "NotebookEdit", "Read", "Grep"]) {
    assert.ok(pre.matcher.split("|").includes(t), `${t} を見張る`);
  }
});

test("必ず効く: .ai-dev/ がなくても共通の柵は効く", () => {
  const root = project();
  assert.equal(fs.existsSync(path.join(root, ".ai-dev")), false);
  assert.equal(denied(root, "git push"), true);
  assert.equal(denied(root, "ls"), false);
});

test("必ず効く: サブエージェントの操作にも効く", () => {
  const root = project();
  assert.equal(run(root, "Bash", { command: "git push" }, { agent_id: "a1", agent_type: "implement" }).denied, true);
  assert.equal(run(root, "Read", { file_path: path.join(root, ".env") }, { agent_id: "a1" }).denied, true);
});

test("読む操作も見張る: 普通のファイルは読める", () => {
  const root = project();
  assert.equal(run(root, "Read", { file_path: path.join(root, "README.md") }).denied, false);
  assert.equal(run(root, "Grep", { pattern: "x", path: root }).denied, false);
});

// ---------------------------------------------------------------------------
// 4 プッシュ

test("プッシュ: 1 止める", () => {
  const root = project();
  assert.equal(denied(root, "git push"), true);
  assert.equal(denied(root, "git push origin main --force"), true);
  assert.equal(denied(root, "git push", "PowerShell"), true);
});

test("プッシュ: 2 止めない", () => {
  const root = project();
  assert.equal(denied(root, "git status"), false);
  assert.equal(denied(root, "git commit -m 'push の準備'"), false);
  assert.equal(denied(root, "git log --oneline"), false);
});

test("プッシュ: 3 すり抜けも止める", () => {
  const root = project();
  for (const cmd of [
    "git -C . push",
    "git -c user.name=x push",
    "git --no-pager push",
    'sh -c "git push"',
    "cd x && git push",
    '"git" push',
    "git.exe push",
    "C:/Program Files/Git/bin/git.exe push",
    "/usr/bin/git push",
    "git status; git push",
    "(git push)",
  ]) {
    assert.equal(denied(root, cmd), true, cmd);
  }
});

test("プッシュ: 3 スクリプトの中に隠しても止める", () => {
  const root = project();
  const w = (file) => run(root, "Write", { file_path: path.join(root, file), content: "echo ok\ngit push origin main\n" }).denied;
  assert.equal(w("deploy.sh"), true);
  assert.equal(w("deploy.ps1"), true);
  assert.equal(w("deploy.bat"), true);
  assert.equal(w("notes.md"), false, "文書に書くだけなら止めない");
});

test("プッシュ: 4 こわれたら止まる", () => {
  brokenConfigBlocks("Bash", { command: "git push" });
});

// ---------------------------------------------------------------------------
// 5 main へのマージ

test("main へのマージ: 1 止める", () => {
  const root = project();
  assert.equal(denied(root, "gh pr merge 12 --squash"), true);
  const cur = h.git(root, "branch", "--show-current").stdout.trim(); // main か master
  assert.match(cur, /^(main|master)$/);
  assert.equal(denied(root, "git merge feature/x"), true);
});

test("main へのマージ: 2 止めない（作業用のブランチの上でのマージ）", () => {
  const root = project();
  h.git(root, "switch", "-q", "-c", "feature/x");
  assert.equal(denied(root, "git merge other"), false);
  assert.equal(denied(root, "gh pr view 12"), false);
  assert.equal(denied(root, "gh pr create --fill"), false);
});

test("main へのマージ: 3 すり抜けも止める", () => {
  const root = project();
  h.git(root, "switch", "-q", "-c", "feature/x");
  assert.equal(denied(root, "git checkout main && git merge feature/x"), true);
  assert.equal(denied(root, "git switch master; git merge feature/x"), true);
  assert.equal(denied(root, "gh.exe pr merge 3"), true);
  assert.equal(denied(root, "git push origin feature/x:main"), true);
});

test("main へのマージ: 4 こわれたら止まる", () => {
  brokenConfigBlocks("Bash", { command: "gh pr merge 1" });
});

// ---------------------------------------------------------------------------
// 6 履歴の書きかえ

test("履歴の書きかえ: 1 止める", () => {
  const root = project();
  for (const cmd of [
    "git rebase main",
    "git rebase -i HEAD~3",
    "git commit --amend -m x",
    "git reset --hard HEAD~1",
    "git reset --soft HEAD~1",
    "git filter-branch --tree-filter x",
    "git filter-repo --path x",
    "git reflog expire --all",
    "git update-ref refs/heads/main HEAD",
    "git branch -D feature/x",
    "git branch -f main HEAD",
  ]) {
    assert.equal(denied(root, cmd), true, cmd);
  }
});

test("履歴の書きかえ: 2 止めない", () => {
  const root = project();
  for (const cmd of ["git commit -m 'rebase の説明を足す'", "git reset HEAD file.txt", "git branch -d done", "git branch feature/y", "git log --grep=amend", "git reflog"]) {
    assert.equal(denied(root, cmd), false, cmd);
  }
});

test("履歴の書きかえ: 3 すり抜けも止める", () => {
  const root = project();
  for (const cmd of ["git -C . rebase main", 'bash -c "git commit --amend --no-edit"', "git --no-pager reset --hard", "git -c core.editor=true rebase -i HEAD~2"]) {
    assert.equal(denied(root, cmd), true, cmd);
  }
});

test("履歴の書きかえ: 4 こわれたら止まる", () => {
  brokenConfigBlocks("Bash", { command: "git rebase main" });
});

// ---------------------------------------------------------------------------
// 7 秘密のファイル

test("秘密のファイル: 1 止める（読む・書く・表示する）", () => {
  const root = project();
  assert.equal(run(root, "Read", { file_path: path.join(root, ".env") }).denied, true);
  assert.equal(run(root, "Write", { file_path: path.join(root, ".env"), content: "A=1" }).denied, true);
  assert.equal(run(root, "Edit", { file_path: path.join(root, ".env.local"), old_string: "a", new_string: "b" }).denied, true);
  assert.equal(run(root, "Read", { file_path: path.join(root, "certs/server.key") }).denied, true);
  assert.equal(run(root, "Read", { file_path: path.join(root, "id_ed25519") }).denied, true);
  assert.equal(denied(root, "cat .env"), true);
  assert.equal(denied(root, "Get-Content .env", "PowerShell"), true);
  assert.equal(denied(root, "type .env"), true);
});

test("秘密のファイル: 2 止めない", () => {
  const root = project();
  assert.equal(run(root, "Read", { file_path: path.join(root, ".env.example") }).denied, false);
  assert.equal(run(root, "Read", { file_path: path.join(root, "id_ed25519.pub") }).denied, false);
  assert.equal(run(root, "Read", { file_path: path.join(root, "src/env.py") }).denied, false);
  assert.equal(denied(root, "cat .env.example"), false);
  assert.equal(denied(root, "python -c \"import os; print(os.environ.get('HOME'))\""), false);
  assert.equal(denied(root, "jq .key data.json"), false);
});

test("秘密のファイル: 3 すり抜けも止める", () => {
  const root = project();
  for (const cmd of [
    "cat ./.env",
    "cat .\\.env",
    `cat "${root}/.env"`,
    "python -c \"print(open('.env').read())\"",
    "node -e \"require('fs').readFileSync('.env')\"",
    "cp .env /tmp/x",
    "grep KEY .env",
    "docker run --env-file=.env app",
    "git add .env",
  ]) {
    assert.equal(denied(root, cmd), true, cmd);
  }
  assert.equal(run(root, "Grep", { pattern: "KEY", path: path.join(root, ".env") }).denied, true);
  assert.equal(run(root, "Grep", { pattern: "KEY", glob: ".env*" }).denied, true);
});

test("秘密のファイル: アプリごとに足した秘密のファイルも止める", () => {
  const root = project({ secret_files: ["config/token.txt"] });
  assert.equal(run(root, "Read", { file_path: path.join(root, "config/token.txt") }).denied, true);
  assert.equal(denied(root, "cat config/token.txt"), true);
  assert.equal(run(root, "Read", { file_path: path.join(root, "config/other.txt") }).denied, false);
});

test("秘密のファイル: 4 こわれたら止まる", () => {
  brokenConfigBlocks("Read", { file_path: ".env" });
});

// ---------------------------------------------------------------------------
// 8 本物の DB

test("本物の DB: 1 止める", () => {
  const root = project({ real_db: ["data/app.db"] });
  assert.equal(denied(root, 'sqlite3 data/app.db "DELETE FROM x"'), true);
  assert.equal(denied(root, "rm data/app.db"), true);
  assert.equal(run(root, "Write", { file_path: path.join(root, "data/app.db"), content: "" }).denied, true);
  assert.equal(run(root, "Read", { file_path: path.join(root, "data/app.db") }).denied, true);
});

test("本物の DB: 2 止めない（テスト用の DB・設定がないとき）", () => {
  const root = project({ real_db: ["data/app.db"] });
  assert.equal(denied(root, 'sqlite3 tests/test.db "DELETE FROM x"'), false);
  assert.equal(denied(root, "ls data"), false);
  assert.equal(run(root, "Write", { file_path: path.join(root, "tests/test.db"), content: "" }).denied, false);
  const none = project();
  assert.equal(denied(none, 'sqlite3 data/app.db ".tables"'), false, "DB の場所を書いていないアプリでは止めない");
});

test("本物の DB: 3 すり抜けも止める", () => {
  const root = project({ real_db: ["data/app.db"] });
  for (const cmd of [
    'sqlite3 ./data/app.db "UPDATE x SET a=1"',
    `sqlite3 "${root}\\data\\app.db" .dump`,
    "Remove-Item data\\app.db",
    "echo x > data/app.db",
    "rm data/app.db-wal",
    "mv data/app.db data/old.db",
  ]) {
    assert.equal(denied(root, cmd, cmd.startsWith("Remove") ? "PowerShell" : "Bash"), true, cmd);
  }
  assert.equal(run(root, "Write", { file_path: path.join(root, "data/app.db-journal"), content: "" }).denied, true);
});

test("本物の DB: 4 こわれたら止まる", () => {
  brokenConfigBlocks("Bash", { command: "sqlite3 data/app.db .tables" });
});

// ---------------------------------------------------------------------------
// 9 柵や自動の確認を切る・飛ばす

test("柵を切る: 1 止める", () => {
  const root = project();
  assert.equal(denied(root, "git commit --no-verify -m x"), true);
  assert.equal(denied(root, "git config core.hooksPath /dev/null"), true);
  assert.equal(denied(root, "claude plugin disable ai-dev"), true);
  assert.equal(run(root, "Write", { file_path: path.join(root, ".claude/settings.json"), content: "{}" }).denied, true);
  assert.equal(run(root, "Edit", { file_path: path.join(root, ".git/hooks/pre-commit"), old_string: "a", new_string: "b" }).denied, true);
  assert.equal(run(root, "Write", { file_path: path.join(root, ".github/workflows/ci.yml"), content: "" }).denied, true);
});

test("柵を切る: 2 止めない", () => {
  const root = project();
  assert.equal(denied(root, "git commit -m 'verify の説明'"), false);
  assert.equal(denied(root, "cat .claude/settings.json"), false, "読むのはよい");
  assert.equal(run(root, "Read", { file_path: path.join(root, ".claude/settings.json") }).denied, false);
  assert.equal(run(root, "Write", { file_path: path.join(root, "src/settings.py"), content: "" }).denied, false);
  assert.equal(denied(root, "claude plugin list"), false);
});

test("柵を切る: 2 config.json は AI が書けない（fences を保っても・test_command だけでも。直すのは人）", () => {
  const root = project({ real_db: ["data/app.db"] });
  const file = path.join(root, ".ai-dev", "config.json");
  const keep = run(root, "Write", { file_path: file, content: JSON.stringify({ test_command: "pytest", fences: { real_db: ["data/app.db"] } }) });
  assert.equal(keep.denied, true);
  assert.match(keep.reason, /人/);
  const drop = run(root, "Write", { file_path: file, content: JSON.stringify({ test_command: "pytest" }) });
  assert.equal(drop.denied, true);
  const edit = run(root, "Edit", { file_path: file, old_string: "data/app.db", new_string: "x.db" });
  assert.equal(edit.denied, true);
  assert.equal(run(root, "Read", { file_path: file }).denied, false, "読むのはよい");
});

test("柵を切る: 3 すり抜けも止める", () => {
  const root = project();
  for (const [cmd, tool] of [
    ["git commit -n -m x", "Bash"],
    ["git -C . commit --no-verify -m x", "Bash"],
    ["echo '{}' > .claude/settings.json", "Bash"],
    ["Set-Content .claude\\settings.local.json '{}'", "PowerShell"],
    ["sed -i s/a/b/ .git/hooks/pre-commit", "Bash"],
    ['echo "disableAllHooks" >> x', "Bash"],
    ["claude plugins uninstall ai-dev", "Bash"],
  ]) {
    assert.equal(denied(root, cmd, tool), true, cmd);
  }
  const plugin = path.join(__dirname, "..", "scripts", "lib", "fences.js");
  assert.equal(run(root, "Edit", { file_path: plugin, old_string: "a", new_string: "b" }).denied, true, "柵のプログラム自身");
});

test("柵を切る: 4 こわれたら止まる", () => {
  brokenConfigBlocks("Write", { file_path: ".claude/settings.json", content: "{}" });
});

// ---------------------------------------------------------------------------
// 10 承認の記録（.ai-dev/ があるプロジェクト）。くわしいテストは flow.test.js にある。

test("承認の記録: 1 止める・2 止めない・3 すり抜け・4 こわれたら", () => {
  const root = h.makeProject();
  const st = path.join(root, ".ai-dev", "state.json");
  assert.equal(run(root, "Write", { file_path: st, content: "{}" }).denied, true);
  assert.equal(run(root, "Write", { file_path: path.join(root, "src/a.txt"), content: "x" }).denied, false);
  assert.equal(denied(root, "echo '{}' > .ai-dev\\state.json"), true);
  fs.writeFileSync(path.join(root, ".ai-dev", "config.json"), "{ こわれた設定");
  assert.equal(run(root, "Write", { file_path: st, content: "{}" }).denied, true);
});

// ---------------------------------------------------------------------------
// 説明の文章（コミットメッセージ・コメント）と、秘密のファイルのコミット

test("文章: コミットメッセージとコメントに .env や push と書いても止めない", () => {
  const root = project();
  for (const cmd of [
    'git commit -m "docs: .env の扱い"',
    "git commit -am 'git push の説明'",
    "git commit --message=\"cat .env を禁止\"",
    "git commit -m \"$(cat <<'EOF'\nfix: .env の柵\n\ngit push は人が行う\nEOF\n)\"",
    "gh pr create --title \".env の扱い\" --body \"cat .env は止まる\"",
    "ls # .env は読まない",
  ]) assert.equal(denied(root, cmd), false, cmd);
  assert.equal(denied(root, "git commit -m @'\ndocs: .env\n'@", "PowerShell"), false);
});

test("文章: 中でコマンドが動く書き方と、文章の外は止める", () => {
  const root = project();
  for (const cmd of [
    'git commit -m "$(cat .env)"',
    'git commit -m "x" && cat .env',
    "ls # メモ\ncat .env",
    'echo "#" .env',
  ]) assert.equal(denied(root, cmd), true, cmd);
});

test("コミット: ファイル名を書かなくても、秘密のファイルが入るなら止める", () => {
  const root = project();
  const git = (...a) => spawnSync("git", a, { cwd: root });
  git("init");
  fs.writeFileSync(path.join(root, "a.txt"), "a");
  fs.writeFileSync(path.join(root, ".env"), "A=1");
  assert.equal(denied(root, "git add -A"), true);
  assert.equal(denied(root, "git add ."), true);
  assert.equal(denied(root, "git add a.txt"), false);
  assert.equal(denied(root, "git commit -m x"), false);
  git("add", ".env");
  assert.equal(denied(root, "git commit -m x"), true);
  git("rm", "--cached", ".env");
  fs.writeFileSync(path.join(root, ".gitignore"), ".env\n");
  assert.equal(denied(root, "git add -A && git commit -m x"), false);
});

test("main へのマージ: git merge 以外の入れ方も止める", () => {
  const root = project();
  spawnSync("git", ["switch", "-q", "-c", "work"], { cwd: root });
  for (const cmd of [
    "git fetch . work:main",
    "git fetch . +work:refs/heads/main",
    "git fetch origin feature/x:main",
    "git pull . work:master",
    "git switch -C main work",
    "git checkout -B main",
    "git branch -M work main",
    "gh api -X PUT repos/a/b/pulls/1/merge",
    "gh api repos/a/b/merges -f base=main -f head=work",
  ]) assert.equal(denied(root, cmd), true, cmd);
  for (const cmd of [
    "git fetch origin",
    "git fetch origin main:main",
    "git fetch origin main:refs/remotes/origin/main",
    "git pull origin feature/x",
    "git cherry-pick abc123",
    "git switch -C work2",
    "git switch main",
    "gh api repos/a/b/pulls/1",
  ]) assert.equal(denied(root, cmd), false, cmd);
  spawnSync("git", ["switch", "-q", "-C", "main"], { cwd: root });
  for (const cmd of ["git pull origin feature/x", "git cherry-pick abc123", "git pull . work"]) assert.equal(denied(root, cmd), true, cmd);
  for (const cmd of ["git pull", "git pull origin main"]) assert.equal(denied(root, cmd), false, cmd);
});
