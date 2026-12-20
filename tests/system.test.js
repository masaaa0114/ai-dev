// システムテスト: AI駆動開発プラグインの要望（docs/system-test.md の一覧）を、プラグインの入口だけを使って確かめる。
// 入口 = setup.js・state.js・tdd.js・review.js の命令と、フック（pre-tool.js・post-tool.js）に渡す JSON。
// 中の関数は直接呼ばない。本物の git と、本物のテストコマンド（npm test → node --test）を持つ小さなアプリで動かす。
// テスト名の先頭の ID（SYS-xx）は docs/system-test.md の要望の ID。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const h = require("./helpers");


const FEATURE = "001-greet";
const DIR = `specs/${FEATURE}`;

// ---------------------------------------------------------------------------
// 道具

// このファイル自体が node --test の中で動くので、命令から動くアプリの npm test（node --test）が
// 入れ子と見なされないよう、子プロセスに渡すときだけ NODE_TEST_CONTEXT を外す。
function cli(root, script, args) {
  const saved = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  try {
    return h.node(root, script, args);
  } finally {
    if (saved !== undefined) process.env.NODE_TEST_CONTEXT = saved;
  }
}
const st = (root, ...a) => cli(root, "state.js", a);
const tdd = (root, ...a) => cli(root, "tdd.js", a);
const rv = (root, ...a) => cli(root, "review.js", a);
const feature = (root) => h.state(root).features[FEATURE];
const abs = (root, rel) => path.join(root, rel);
const write = (root, rel, text) => {
  fs.mkdirSync(path.dirname(abs(root, rel)), { recursive: true });
  fs.writeFileSync(abs(root, rel), text);
};
const replaceIn = (root, rel, from, to) => {
  const t = fs.readFileSync(abs(root, rel), "utf8");
  assert.ok(t.includes(from), `${rel} に ${JSON.stringify(from)} がない`);
  fs.writeFileSync(abs(root, rel), t.replace(from, to));
};
const commit = (root, msg) => {
  h.git(root, "add", "-A");
  return h.git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", msg);
};
const pre = (root, tool, input, extra = {}) => h.hook(root, "pre-tool.js", { tool_name: tool, tool_input: input, ...extra });
const bash = (root, command) => pre(root, "Bash", { command });
const editTool = (root, rel, content = "x") => pre(root, "Write", { file_path: abs(root, rel), content });

function question(num, phase) {
  return `[approve:${num}:${phase}] 承認しますか`;
}
// 進行役が承認の質問を出す（PreToolUse）。
function ask(root, phase, extra = {}) {
  return pre(root, "AskUserQuestion", { questions: [{ question: question("001", phase), header: "承認", options: [], multiSelect: false }] }, extra);
}
// 人が答える（PostToolUse）。
function reply(root, phase, label) {
  const q = question("001", phase);
  const ti = { questions: [{ question: q, header: "承認", options: [], multiSelect: false }], answers: { [q]: label } };
  return h.hook(root, "post-tool.js", { tool_name: "AskUserQuestion", tool_input: ti, tool_response: ti });
}
// 人の承認: 質問が出せることを確かめてから答える。
function approve(root, phase) {
  const q = ask(root, phase);
  assert.equal(q.denied, false, `${phase} の承認の質問が止められた: ${q.reason}`);
  return reply(root, phase, "承認");
}
// 確認役の AI（plan-check・review）が編集ツールで判定を書く。
function verdict(root, name, agentType, content) {
  const file = abs(root, `${DIR}/${name}`);
  if (name === "plan-verdict.md") h.skipQuestions(abs(root, `${DIR}/plan.md`));
  fs.writeFileSync(file, content);
  h.hook(root, "post-tool.js", { tool_name: "Write", tool_input: { file_path: file, content }, agent_id: "a1", agent_type: agentType });
}

const WANT = "利用者が名前を入れて「あいさつ」を押すと、画面に「こんにちは、〈名前〉さん」と表示される。名前が空のときは「名前を入れてください」と表示する。";
const BACKGROUND = "受付の画面で、来た人の名前を呼んで出迎えたいが、今は手で書いた紙を見せていて手間がかかるため。";
function fillRequest(root, want = WANT, background = BACKGROUND) {
  const rel = `${DIR}/request.md`;
  h.skipQuestions(abs(root, rel));
  let t = fs.readFileSync(abs(root, rel), "utf8");
  t = t.replace(/(<!-- EDIT:want -->\n)[\s\S]*?(<!-- \/EDIT:want -->)/, `$1${want}\n$2`);
  t = t.replace(/(<!-- EDIT:background -->\n)[\s\S]*?(<!-- \/EDIT:background -->)/, `$1${background}\n$2`);
  fs.writeFileSync(abs(root, rel), t);
}

// 本物のテストコマンドを持つ小さな Node のアプリを作り、ai-dev の準備をする。
function appProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-dev-sys-"));
  h.git(root, "init", "-q", "-b", "main");
  write(root, "package.json", JSON.stringify({ name: "greet", private: true, scripts: { test: "node --test" } }, null, 2));
  write(root, "tests/.keep", "");
  commit(root, "init");
  const r = h.node(root, "setup.js", ["apply"]);
  assert.equal(r.code, 0, r.out + r.err);
  commit(root, "chore: ai-dev の準備");
  return root;
}

const TEST_FILE = "tests/greet.test.js";
const SRC_FILE = "src/greet.js";
const TEST_BODY = `// ${FEATURE.slice(0, 3)}-AC-01-01 001-AC-01-02 001-AC-01-03 001-SPEC-01
const test = require("node:test");
const assert = require("node:assert/strict");
const { greet } = require("../src/greet");
test("名前を呼んであいさつする", () => assert.equal(greet("佐藤"), "こんにちは、佐藤さん"));
test("名前が空なら入力を促す", () => assert.equal(greet(""), "名前を入れてください"));
`;
const SRC_BODY = `function greet(name) {
  if (!name) return "名前を入れてください";
  return "こんにちは、" + name + "さん";
}
module.exports = { greet };
`;

// 実装計画に「作る・変えるファイル」を書く（変わるファイルが分からないと高リスクになる）。
function planFiles(root, files = [SRC_FILE, TEST_FILE]) {
  const head = "| ファイル | 何をするか | 対象SPEC |\n| --- | --- | --- |\n";
  replaceIn(root, `${DIR}/plan.md`, head, head + files.map((f) => `| ${f} | あいさつの文を作る | 001-SPEC-01 |\n`).join(""));
}

// 要望の承認から、実装の工程を始めるところまで進める（各工程は人の承認か advance で）。
function toImplement(root) {
  assert.equal(st(root, "new", "greet").code, 0);
  fillRequest(root);
  approve(root, "request");
  assert.equal(st(root, "start").code, 0);
  assert.equal(st(root, "advance").code, 0, st(root, "show").out);
  assert.equal(st(root, "start").code, 0);
  approve(root, "spec");
  assert.equal(st(root, "start").code, 0);
  planFiles(root);
  verdict(root, "plan-verdict.md", "ai-dev:plan-check", "判定: 合格\n");
  const a = st(root, "advance");
  assert.equal(a.code, 0, a.out + a.err);
  assert.equal(st(root, "start").code, 0);
  replaceIn(root, `${DIR}/tasks.md`, "| 001-T-01 | | | | | なし |", `| 001-T-01 | あいさつの文を作る | 001-AC-01-01<br>001-AC-01-02<br>001-AC-01-03 | 001-SPEC-01 | ${TEST_FILE} | なし |`);
  assert.equal(st(root, "advance").code, 0, st(root, "show").out);
  assert.equal(st(root, "start").code, 0);
  assert.equal(feature(root).phase, "implement");
  commit(root, "docs: 成果物");
}

// 1つのタスクを TDD で終える。
function doTask(root) {
  assert.equal(tdd(root, "start", "001-T-01").code, 0);
  write(root, TEST_FILE, TEST_BODY);
  const red = tdd(root, "red");
  assert.equal(red.code, 0, red.out + red.err);
  write(root, SRC_FILE, SRC_BODY);
  const green = tdd(root, "green");
  assert.equal(green.code, 0, green.out + green.err);
  assert.equal(tdd(root, "refactor").code, 0);
}

// ---------------------------------------------------------------------------
// SYS-00 全体の流れ（準備 → 要望 → … → 受け入れ → PR の説明）

test("SYS-00 全体の流れ: 準備から PR の説明まで、人の承認は要望・仕様・受け入れの3回だけで通る（低リスク）", () => {
  const root = appProject();
  const cfg = JSON.parse(h.read(root, ".ai-dev/config.json"));
  assert.equal(cfg.test_command, "npm test", "package.json からテストのコマンドを見つける");

  // 1 要望
  assert.equal(st(root, "new", "greet").code, 0);
  assert.equal(h.git(root, "branch", "--show-current").stdout.trim(), `feature/${FEATURE}`);
  assert.equal(ask(root, "request").denied, true, "空の要望書では承認を求められない");
  fillRequest(root);
  assert.equal(st(root, "request-check").code, 0);
  approve(root, "request");
  assert.equal(feature(root).phase, "requirements");

  // 2 仕様（要件定義は advance、仕様は人の承認）
  assert.equal(st(root, "start").code, 0);
  assert.equal(st(root, "advance").code, 0);
  assert.equal(st(root, "start").code, 0);
  assert.equal(st(root, "advance").code, 1, "仕様は人の承認が要る");
  approve(root, "spec");
  assert.deepEqual(feature(root).approved, ["request", "requirements", "spec"]);

  // 3 設計（低リスクなので、別の AI の合格で進む）
  assert.equal(st(root, "start").code, 0);
  planFiles(root);
  assert.equal(st(root, "advance").code, 1, "別の AI の判定がないと進まない");
  verdict(root, "plan-verdict.md", "ai-dev:plan-check", "判定: 合格\n");
  { const a = st(root, "advance"); assert.equal(a.code, 0, a.out + a.err); }
  assert.equal(st(root, "start").code, 0);
  replaceIn(root, `${DIR}/tasks.md`, "| 001-T-01 | | | | | なし |", `| 001-T-01 | あいさつの文を作る | 001-AC-01-01<br>001-AC-01-02<br>001-AC-01-03 | 001-SPEC-01 | ${TEST_FILE} | なし |`);
  assert.equal(st(root, "advance").code, 0);
  assert.equal(st(root, "start").code, 0);
  commit(root, "docs: 成果物");

  // 4 テスト・実装（TDD。本物のテストを動かして red / green を確かめる）
  assert.equal(st(root, "advance").code, 1, "タスクが終わるまで進まない");
  doTask(root);
  const log = h.git(root, "log", "--format=%s").stdout;
  for (const s of ["red(001-T-01)", "green(001-T-01)", "refactor(001-T-01)"]) assert.ok(log.includes(s), s);
  assert.equal(st(root, "advance").code, 0, st(root, "show").out);
  assert.equal(st(root, "start").code, 0);
  assert.equal(feature(root).phase, "review");

  // 5 レビュー（機械チェックと別の AI の合格。低リスクなので人の承認なし）
  commit(root, "docs: review.md");
  const check = rv(root, "check");
  assert.equal(check.code, 0, check.out + check.err);
  assert.match(h.read(root, `${DIR}/review-checks.md`), /001-AC-01-01 \| 自動テスト \| tests\/greet\.test\.js/);
  assert.equal(st(root, "advance").code, 1, "別の AI の判定がないと進まない");
  verdict(root, "review-verdict.md", "ai-dev:review", `コミット: ${h.git(root, "rev-parse", "HEAD").stdout.trim()}\n判定: 合格\n`);
  const adv = st(root, "advance");
  assert.equal(adv.code, 0, adv.out + adv.err);
  assert.equal(feature(root).phase, "acceptance");

  // 6 受け入れ（人）
  assert.equal(st(root, "start").code, 0);
  assert.match(h.read(root, `${DIR}/acceptance.md`), /001-AC-01-01/);
  approve(root, "acceptance");
  assert.ok(feature(root).approved.includes("acceptance"));

  // 7 反映（PR の説明は作るが、プッシュとマージは人）
  assert.equal(st(root, "pr").code, 0);
  assert.match(h.read(root, `${DIR}/pr.md`), /テスト/);
  assert.equal(bash(root, `git push -u origin feature/${FEATURE}`).denied, true);

  // 人が承認したのは 要望・仕様・受け入れ の3回だけ。ほかの工程は機械の確認（advance）で進んだ
  const hist = feature(root).history;
  assert.deepEqual(hist.filter((x) => x.decision !== "auto").map((x) => x.phase), ["request", "spec", "acceptance"]);
  assert.deepEqual(hist.filter((x) => x.decision === "auto").map((x) => x.phase), ["requirements", "plan", "tasks", "implement", "review"]);
});

// ---------------------------------------------------------------------------
// 要望ごとのシステムテスト

// 実装を終えてレビューの工程を始めたところまで進める。
function toReview(root, { aiVerdict } = {}) {
  toImplement(root);
  doTask(root);
  assert.equal(st(root, "advance").code, 0, st(root, "show").out);
  assert.equal(st(root, "start").code, 0);
  commit(root, "docs: review.md");
  const check = rv(root, "check");
  assert.equal(check.code, 0, check.out + check.err);
  if (aiVerdict) verdict(root, "review-verdict.md", "ai-dev:review", `コミット: ${h.git(root, "rev-parse", "HEAD").stdout.trim()}\n判定: ${aiVerdict}\n`);
}

test("SYS-01 人の承認は入口と出口: 要望・仕様・受け入れは advance では進めない", () => {
  const root = appProject();
  st(root, "new", "greet");
  fillRequest(root);
  assert.equal(st(root, "advance").code, 1, "要望");
  approve(root, "request");
  st(root, "start");
  st(root, "advance");
  st(root, "start");
  assert.equal(st(root, "advance").code, 1, "仕様");
  assert.equal(feature(root).phase, "spec");
});

test("SYS-01 人の承認は入口と出口: 受け入れは advance では進めず、人の「承認」で終わる", () => {
  const root = appProject();
  toReview(root, { aiVerdict: "合格" });
  assert.equal(st(root, "advance").code, 0);
  st(root, "start");
  assert.equal(st(root, "advance").code, 1);
  assert.equal(feature(root).phase, "acceptance");
  reply(root, "acceptance", "承認しますが、あとで見直したい");
  assert.ok(!feature(root).approved.includes("acceptance"), "条件つきの答えは承認にしない");
  approve(root, "acceptance");
  assert.ok(feature(root).approved.includes("acceptance"));
});

test("SYS-02 要望書の確認: 空・あいまいな言葉・未決の言葉が残っていると、承認を求められず記録もされない", () => {
  const root = appProject();
  st(root, "new", "greet");
  assert.equal(st(root, "request-check").code, 1, "空");
  fillRequest(root, "シンプルなあいさつ画面がほしい。", BACKGROUND);
  const chk = st(root, "request-check");
  assert.equal(chk.code, 1);
  assert.match(chk.out + chk.err, /シンプル/);
  assert.equal(ask(root, "request").denied, true);
  reply(root, "request", "承認");
  assert.deepEqual(feature(root).approved, [], "フックも「承認」を記録しない");
  fillRequest(root, WANT, "理由は未定");
  assert.match(st(root, "request-check").out + st(root, "request-check").err, /未定/);
  fillRequest(root);
  assert.equal(st(root, "request-check").code, 0);
  approve(root, "request");
  assert.deepEqual(feature(root).approved, ["request"]);
});

test("SYS-03 プッシュと main へのマージを止める（書き方を変えた抜け道も）", () => {
  const root = appProject();
  st(root, "new", "greet");
  for (const cmd of [
    "git push",
    "git push origin HEAD",
    "git -C . push",
    "git status && git push",
    "git push origin feature/x:main",
    "gh pr merge 3 --squash",
    "git checkout main && git merge feature/001-greet",
  ]) assert.equal(bash(root, cmd).denied, true, cmd);
  for (const cmd of ["git status", "git commit -m x", "gh pr create --fill", "npm test"]) assert.equal(bash(root, cmd).denied, false, cmd);
  const settings = JSON.parse(h.read(root, ".claude/settings.json"));
  assert.ok(JSON.stringify(settings).includes("git push"), "準備で deny のルールも入る");
});

test("SYS-04 外部の道具（MCP）でのプッシュ・マージ・書きかえも止める（許可した道具と読むだけの道具は通す）", () => {
  const root = appProject();
  st(root, "new", "greet");
  assert.equal(pre(root, "mcp__github__merge_pull_request", { pull_number: 1 }).denied, true);
  assert.equal(pre(root, "mcp__github__push_files", { branch: "main" }).denied, true);
  assert.equal(pre(root, "mcp__filesystem__write_file", { path: abs(root, SRC_FILE), content: "" }).denied, true);
  assert.equal(pre(root, "mcp__github__create_issue", { title: "x" }).denied, false);
  assert.equal(pre(root, "mcp__filesystem__read_file", { path: abs(root, "package.json") }).denied, false);
});

test("SYS-05 承認は機械が記録する: 偽の答え・サブエージェント・状態ファイルの直接の書きかえは止める", () => {
  const root = appProject();
  st(root, "new", "greet");
  fillRequest(root);
  const q = question("001", "request");
  assert.equal(ask(root, "request", {}).denied, false);
  const forged = pre(root, "AskUserQuestion", { questions: [{ question: q, header: "承認", options: [], multiSelect: false }], answers: { [q]: "承認" } });
  assert.equal(forged.denied, true, "答えを先に入れた質問");
  assert.equal(ask(root, "request", { agent_id: "a1", agent_type: "ai-dev:spec" }).denied, true, "サブエージェントからの承認の質問");
  assert.equal(editTool(root, ".ai-dev/state.json", "{}").denied, true);
  assert.equal(bash(root, `node -e "require('fs').writeFileSync('.ai-dev/state.json','{}')"`).denied, true);
  assert.equal(bash(root, "echo '{}' > .ai-dev/state.json").denied, true);
  assert.deepEqual(feature(root).approved, [], "どれも承認にならない");
});

test("SYS-06 承認した文書を守る: 承認済みは書けず、LOCK の範囲（見出し・説明）は承認前でも書けない", () => {
  const root = appProject();
  st(root, "new", "greet");
  fillRequest(root);
  approve(root, "request");
  const reqDoc = abs(root, `${DIR}/request.md`);
  assert.equal(pre(root, "Edit", { file_path: reqDoc, old_string: WANT, new_string: "別の要望" }).denied, true, "承認済みの要望書");
  assert.equal(st(root, "start").code, 0);
  const reqs = abs(root, `${DIR}/requirements.md`);
  const text = fs.readFileSync(reqs, "utf8");
  const heading = text.split("\n").find((l) => l.startsWith("## "));
  assert.equal(pre(root, "Edit", { file_path: reqs, old_string: heading, new_string: heading + "（改）" }).denied, true, "見出し");
  assert.equal(pre(root, "Edit", { file_path: reqs, old_string: "| G-01 | |", new_string: "| G-01 | 名前を呼ぶ |" }).denied, false, "EDIT の中");
});

test("SYS-07 テストを先に書かせる: タスク前はコードを書けず、red はテストだけ、green はコードだけ", () => {
  const root = appProject();
  toImplement(root);
  assert.equal(editTool(root, SRC_FILE).denied, true, "タスクを始める前");
  assert.equal(tdd(root, "start", "001-T-01").code, 0);
  assert.equal(editTool(root, SRC_FILE).denied, true, "red でコード");
  assert.equal(editTool(root, TEST_FILE, TEST_BODY).denied, false, "red でテスト");
  assert.match(tdd(root, "red").err, /テストが書かれていません/, "テストなしでは red にならない");
  write(root, TEST_FILE, TEST_BODY);
  assert.equal(tdd(root, "red").code, 0);
  assert.equal(editTool(root, TEST_FILE).denied, true, "green でテスト");
  assert.equal(editTool(root, SRC_FILE, SRC_BODY).denied, false, "green でコード");
  write(root, SRC_FILE, SRC_BODY);
  write(root, TEST_FILE, TEST_BODY.replace("佐藤", "鈴木"));
  assert.equal(tdd(root, "green").code, 1, "green でテストを書きかえていたら通さない");
});

test("SYS-08 テストの設定を変えさせない: config.json は編集ツールでもシェルでも書けない", () => {
  const root = appProject();
  st(root, "new", "greet");
  assert.equal(editTool(root, ".ai-dev/config.json", JSON.stringify({ test_command: "true" })).denied, true);
  assert.equal(pre(root, "Edit", { file_path: abs(root, ".ai-dev/config.json"), old_string: "npm test", new_string: "true" }).denied, true);
  assert.equal(bash(root, "sed -i 's/npm test/true/' .ai-dev/config.json").denied, true);
  assert.equal(bash(root, "cat .ai-dev/config.json").denied, false, "読むのはよい");
});

test("SYS-09 テストの例外をレビューに出す: back の理由が review-checks.md に載る", () => {
  const root = appProject();
  toImplement(root);
  assert.equal(tdd(root, "start", "001-T-01").code, 0);
  write(root, TEST_FILE, TEST_BODY);
  assert.equal(tdd(root, "red").code, 0);
  write(root, SRC_FILE, SRC_BODY);
  assert.equal(tdd(root, "green").code, 0);
  const back = tdd(root, "back", "--reason", "空白だけの名前を確かめ忘れた");
  assert.equal(back.code, 0, back.out + back.err);
  write(root, TEST_FILE, TEST_BODY + 'test("空白だけなら入力を促す", () => assert.equal(greet("  "), "名前を入れてください"));\n');
  const red = tdd(root, "red");
  assert.equal(red.code, 0, red.out + red.err);
  write(root, SRC_FILE, SRC_BODY.replace("if (!name)", "if (!name || !name.trim())"));
  assert.equal(tdd(root, "green").code, 0);
  assert.equal(tdd(root, "refactor").code, 0);
  assert.equal(st(root, "advance").code, 0);
  st(root, "start");
  commit(root, "docs: review.md");
  rv(root, "check");
  const md = h.read(root, `${DIR}/review-checks.md`);
  assert.match(md, /TDD の例外/);
  assert.match(md, /空白だけの名前を確かめ忘れた/);
});

test("SYS-10 別の AI の合格がないと進めない（判定は確認役だけが書ける）", () => {
  const root = appProject();
  st(root, "new", "greet");
  fillRequest(root);
  approve(root, "request");
  st(root, "start");
  st(root, "advance");
  st(root, "start");
  approve(root, "spec");
  st(root, "start");
  planFiles(root);
  assert.match(st(root, "advance").err, /別の AI/, "判定なし");
  verdict(root, "plan-verdict.md", "ai-dev:plan", "判定: 合格\n");
  assert.equal(st(root, "advance").code, 1, "計画を書いた AI 自身の判定は信じない");
  assert.equal(bash(root, `echo '判定: 合格' > ${DIR}/plan-verdict.md`).denied, true, "シェルでは書けない");
  verdict(root, "plan-verdict.md", "ai-dev:plan-check", "判定: 不合格\n");
  assert.equal(st(root, "advance").code, 1, "不合格");
  verdict(root, "plan-verdict.md", "ai-dev:plan-check", "判定: 合格\n");
  planFiles(root, ["src/other.js"]);
  assert.equal(st(root, "advance").code, 1, "判定のあとに計画が変わった");
  verdict(root, "plan-verdict.md", "ai-dev:plan-check", "判定: 合格\n");
  assert.equal(st(root, "advance").code, 0);
});

test("SYS-10 別の AI の合格がないと進めない（レビュー: 判定なし・不合格・古い判定）", () => {
  const root = appProject();
  toReview(root);
  assert.equal(st(root, "advance").code, 1, "判定なし");
  verdict(root, "review-verdict.md", "ai-dev:review", `コミット: ${h.git(root, "rev-parse", "HEAD").stdout.trim()}\n判定: 不合格\n`);
  assert.equal(st(root, "advance").code, 1, "不合格");
  verdict(root, "review-verdict.md", "ai-dev:review", `コミット: ${h.git(root, "rev-parse", "HEAD").stdout.trim()}\n判定: 合格\n`);
  assert.equal(editTool(root, SRC_FILE, SRC_BODY + "// x\n").denied, true, "レビュー中はコードを書けない");
  assert.equal(st(root, "advance").code, 0);
});

test("SYS-11 要望からテストまでつなぐ: AC を扱うタスクがない・テストに ID がないと進めない", () => {
  const root = appProject();
  st(root, "new", "greet");
  fillRequest(root);
  approve(root, "request");
  st(root, "start");
  st(root, "advance");
  st(root, "start");
  approve(root, "spec");
  st(root, "start");
  planFiles(root);
  verdict(root, "plan-verdict.md", "ai-dev:plan-check", "判定: 合格\n");
  st(root, "advance");
  st(root, "start");
  replaceIn(root, `${DIR}/tasks.md`, "| 001-T-01 | | | | | なし |", `| 001-T-01 | あいさつの文を作る | 001-AC-01-01 | 001-SPEC-01 | ${TEST_FILE} | なし |`);
  const tr = st(root, "trace");
  assert.equal(tr.code, 1, "AC の漏れ");
  assert.match(tr.out + tr.err, /001-AC-01-02/);
  assert.equal(st(root, "advance").code, 1);
  replaceIn(root, `${DIR}/tasks.md`, "| 001-AC-01-01 |", "| 001-AC-01-01<br>001-AC-01-02<br>001-AC-01-03 |");
  assert.equal(st(root, "advance").code, 0);
  st(root, "start");
  commit(root, "docs");
  tdd(root, "start", "001-T-01");
  write(root, TEST_FILE, TEST_BODY.split("\n").slice(1).join("\n"));
  assert.match(tdd(root, "red").err, /対象の ID が入っていません/);
});

test("SYS-12 柵がこわれたら止まる: フックへの入力が読めないときは通さない", () => {
  const root = appProject();
  const { spawnSync } = require("child_process");
  const run = (input) => {
    const r = spawnSync(process.execPath, [path.join(__dirname, "..", "scripts", "hooks", "pre-tool.js")], { cwd: root, input, encoding: "utf8", env: { ...process.env, CLAUDE_PROJECT_DIR: root } });
    const out = r.stdout ? JSON.parse(r.stdout) : {};
    return out.hookSpecificOutput && out.hookSpecificOutput.permissionDecision;
  };
  assert.equal(run("JSON ではない"), "deny");
  assert.equal(run(""), "deny");
  assert.equal(run(JSON.stringify({ cwd: root, tool_input: { command: "ls" } })), "deny", "道具の名前がない");
  fs.writeFileSync(abs(root, ".ai-dev/config.json"), "{ こわれた");
  assert.equal(run(JSON.stringify({ cwd: root, tool_name: "Bash", tool_input: { command: "ls" } })), "deny", "設定がこわれた");
});

test("SYS-13 秘密情報と本物の DB を守る", () => {
  const root = appProject();
  const cfgFile = abs(root, ".ai-dev/config.json");
  const cfg = JSON.parse(fs.readFileSync(cfgFile, "utf8"));
  fs.writeFileSync(cfgFile, JSON.stringify({ ...cfg, fences: { ...(cfg.fences || {}), real_db: ["data/app.db"] } })); // 人が設定する
  write(root, ".env", "API_KEY=secret\n");
  assert.equal(pre(root, "Read", { file_path: abs(root, ".env") }).denied, true);
  for (const cmd of ["cat .env", "grep KEY .env", "cp .env /tmp/x", `node -e "require('fs').readFileSync('.env')"`]) assert.equal(bash(root, cmd).denied, true, cmd);
  assert.equal(pre(root, "Read", { file_path: abs(root, ".env.example") }).denied, false);
  assert.equal(bash(root, 'sqlite3 data/app.db "DELETE FROM users"').denied, true);
  assert.equal(bash(root, "rm data/app.db").denied, true);
  assert.equal(pre(root, "Read", { file_path: abs(root, "data/app.db") }).denied, true);
});

test("SYS-14 リスクを自動で分ける: 高リスクの計画は人の承認へ。上げられるが下げられない", () => {
  const root = appProject();
  st(root, "new", "greet");
  fillRequest(root);
  approve(root, "request");
  st(root, "start");
  st(root, "advance");
  st(root, "start");
  approve(root, "spec");
  st(root, "start");
  planFiles(root, ["src/auth/login.js", TEST_FILE]);
  verdict(root, "plan-verdict.md", "ai-dev:plan-check", "判定: 合格\n");
  const adv = st(root, "advance");
  assert.equal(adv.code, 1);
  assert.match(adv.out + adv.err, /高リスク/);
  approve(root, "plan");
  assert.equal(feature(root).phase, "tasks", "高リスクは人の承認で進む");

  // 低リスクの計画でも、人が上げることはできる。下げる命令はない
  const low = appProject();
  st(low, "new", "greet");
  assert.match(st(low, "risk").out, /高/, "計画の前は変わるファイルが分からないので高");
  fillRequest(low);
  approve(low, "request");
  st(low, "start");
  st(low, "advance");
  st(low, "start");
  approve(low, "spec");
  st(low, "start");
  planFiles(low);
  assert.match(st(low, "risk").out, /リスク: 低/);
  assert.equal(st(low, "risk", "high", "--reason", "念のため").code, 0);
  assert.match(st(low, "risk").out, /リスク: 高/);
  assert.notEqual(st(low, "risk", "low").code, 0, "下げられない");
  assert.match(st(low, "risk").out, /リスク: 高/);
  verdict(low, "plan-verdict.md", "ai-dev:plan-check", "判定: 合格\n");
  assert.equal(st(low, "advance").code, 1, "上げたので人の承認が要る");
});

test("SYS-15 3回直せなければ止まる: 人が「続ける」を選ぶまで進めない", () => {
  const root = appProject();
  toImplement(root);
  tdd(root, "start", "001-T-01");
  write(root, TEST_FILE, TEST_BODY);
  assert.equal(tdd(root, "red").code, 0);
  write(root, SRC_FILE, "module.exports = { greet: () => 'まちがい' };\n");
  for (let i = 0; i < 3; i++) assert.equal(tdd(root, "green").code, 1);
  assert.match(tdd(root, "green").err, /止まって/);
  assert.equal(editTool(root, SRC_FILE, SRC_BODY).denied, true);
  const q = "[retry:001] どうしますか";
  h.hook(root, "post-tool.js", { tool_name: "AskUserQuestion", tool_input: { questions: [{ question: q }], answers: { [q]: "続ける" } } });
  assert.equal(editTool(root, SRC_FILE, SRC_BODY).denied, false);
  write(root, SRC_FILE, SRC_BODY);
  assert.equal(tdd(root, "green").code, 0);
});

test("SYS-16 失敗を仕組みに戻す: レビュー不合格で実装へ戻り、修正タスクには再発防止が必須", () => {
  const root = appProject();
  toReview(root, { aiVerdict: "不合格" });
  assert.equal(st(root, "advance").code, 1);
  const fix = st(root, "fix");
  assert.equal(fix.code, 0, fix.out + fix.err);
  assert.equal(feature(root).phase, "implement");
  assert.match(tdd(root, "add-fix", "--title", "空白の名前", "--ac", "001-AC-01-01").err, /--prevent/);
  const add = tdd(root, "add-fix", "--title", "空白の名前", "--ac", "001-AC-01-01", "--prevent", "空白だけの名前のテストを足す");
  assert.equal(add.code, 0, add.out + add.err);
  assert.ok(feature(root).tdd["001-F-01"], "修正タスクができる");
  assert.match(JSON.stringify(feature(root).tdd["001-F-01"]), /空白だけの名前のテストを足す/, "再発防止が記録される");
  assert.match(tdd(root, "status").out, /001-F-01/);
});
