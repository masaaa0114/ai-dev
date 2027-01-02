// PreToolUse: ツールを使う前に止めるガードレール。
// 1) どのプロジェクトでも必ず効く柵（lib/fences.js）。.ai-dev/ がなくても動く。
// 2) .ai-dev/ があるプロジェクトだけの柵（承認・LOCK・TDD）。
// 柵の中でエラーが起きたり、入力が読めなかったりしたら、通さずに止める（fail-closed）。
const fs = require("fs");
const path = require("path");
const c = require("../lib/common");
const { toLf } = require("../lib/lock");
const tdd = require("../lib/tdd");
const { projectPath } = require("../lib/questions");
const { readInput, deny, setOnDeny, askHuman, logError } = require("../lib/hookio");
const fences = require("../lib/fences");
const features = require("../lib/features");
const gate = require("../lib/gate");
const fenceLog = require("../lib/fence-log");
const asks = require("../lib/asks");
const flow = require("../lib/flow");

const APPROVE_MARK = /\[approve:(\d{3}):([a-z]+)\]/;
const REWIND_MARK = /\[rewind:(\d{3})\]/;
const RETRY_MARK = /\[retry:(\d{3})\]/;
const STEP_MARK = /\[step:(\d{3}):(x\d+)\]/;
const EDIT_TOOLS = ["Edit", "Write", "MultiEdit", "NotebookEdit"];

// フックの入口。どのプロジェクトでも効く柵を通したあと、ツールの種類ごとに承認の質問・コマンド・ファイルの編集を確かめる。
async function main() {
  const input = await readInput();
  if (!input || typeof input !== "object" || typeof input.tool_name !== "string") {
    deny("柵が、操作の中身を読めませんでした。安全のため止めました。");
  }
  let root = null;
  try {
    root = c.findProjectRoot(input.cwd);
    // 実体のパスで比べる（シンボリックリンクや Windows の短い名前で、場所の判定がずれないように）。
    if (root) root = c.realPath(root);
    if (root) setOnDeny((reason) => fenceLog.add(root, input, reason));
    const projectDir = root || c.realPath(process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd());
    const reason = fences.check(input, projectDir);
    if (reason) deny(reason);
    if (!root) return;
    const tool = input.tool_name;
    const ti = input.tool_input || {};
    if (tool === "AskUserQuestion") return checkApprovalQuestion(root, input, ti);
    if (tool === "Bash" || tool === "PowerShell") return checkCommand(ti.command || "", input);
    if (EDIT_TOOLS.includes(tool)) {
      const outside = fences.outsideWorktreeReason(ti.file_path || ti.notebook_path, root);
      if (outside) deny(outside);
      // レビューの判定は、実装を書いた本人（進行役・implement の担当）には書かせない。
      if (/(^|[\\/])(review-verdict|ai-review)\.md$/i.test(ti.file_path || "")) {
        if (!/(^|:)review$/.test(input.agent_type || "")) deny("review-verdict.md は、レビューする AI（ai-dev:review）だけが書けます。");
        return;
      }
      // 実装計画の確認は、作った本人（進行役・plan の担当）には書かせない。
      if (/(^|[\\/])(plan-verdict|design-check)\.md$/i.test(ti.file_path || "")) {
        if (!/(^|:)plan-check$/.test(input.agent_type || "")) deny("plan-verdict.md は、実装計画を確認する AI（ai-dev:plan-check）だけが書けます。");
        return;
      }
      return checkEdit(root, tool, ti);
    }
  } catch (err) {
    failClosed(root, err);
  }
}

// 柵の中でエラーが起きたら、記録して止める。
function failClosed(root, err) {
  logError(root, err);
  deny(`柵の中でエラーが起きたので、安全のため止めました（${err && err.message ? err.message : err}）。柵を直す必要があるときは、人に知らせてください。`);
}

// 承認の質問: 答えが先に埋まっていたら偽造とみなす。質問してよい状態かも確かめる。
function checkApprovalQuestion(root, input, ti) {
  const marks = [APPROVE_MARK, REWIND_MARK, RETRY_MARK, STEP_MARK];
  const asked = (ti.questions || []).filter((q) => marks.some((re) => re.test(q.question || "")));
  if (asked.length === 0) return;
  if (ti.answers && Object.keys(ti.answers).length > 0) {
    deny("承認の質問に、答え（answers）が最初から入っています。answers は空のまま、人に選んでもらってください。");
  }
  if (input.agent_id) deny("承認の質問を出せるのは /dev（メインのセッション）だけです。");
  const state = c.loadState(root);
  const byNum = (num) => Object.keys(state.features).find((k) => k.startsWith(num + "-"));
  for (const q of asked) {
    const [ap, rw, , st] = marks.map((re) => (q.question || "").match(re));
    let why = null;
    if (rw) why = byNum(rw[1]) ? gate.rewindBlocker(state, byNum(rw[1])) : `機能 ${rw[1]} は state.json にありません。`;
    else if (st) why = byNum(st[1]) ? gate.stepBlocker(state, byNum(st[1]), st[2]) : `機能 ${st[1]} は state.json にありません。`;
    else if (ap && features.isMark(ap[1], ap[2])) why = gate.featureListBlocker(root);
    else if (ap) why = byNum(ap[1]) ? gate.approvalBlocker(root, state, byNum(ap[1]), ap[2]) : `機能 ${ap[1]} は state.json にありません。`;
    if (why) deny(why);
  }
  // 人が管理画面を開いている間は、画面で答えてもらう（ターミナルと画面の両方に質問が残らないように）。
  if (asks.livePanel(root)) deny("人が管理画面を開いているので、承認の質問は画面に出します。AskUserQuestion ではなく、state.js ask <工程> を使ってください（戻り先は ask rewind、止まったタスクは ask retry <タスクID>、足したステップは ask step <ID>）。");
}

// サブエージェントが使ってよい state.js の命令は、見るだけのもの（show・trace）。
const STATE_WRITE = /state\.js["']?\s+(features\s+start|new|start|note|switch|rewind|amend|ui|verify|advance|risk|fix|pr|ask|step)\b/;

// Bash・PowerShell のコマンド: state.json・判定ファイル・テンプレートを直接書きかえる操作と、サブエージェントの状態を変える命令を止める。
function checkCommand(cmd, input) {
  if (/\.ai-dev[\\/]+state\.json/i.test(cmd)) {
    deny("state.json を直接さわらないでください。scripts/state.js を使ってください（承認はフックだけが記録します）。");
  }
  // 2>/dev/null などの害のない書き方は、書きこみとみなさない（読むだけのコマンドを止めないように）。
  const text = fences.dropHarmlessRedirects(cmd);
  if (/(plan-verdict|review-verdict|design-check|ai-review)\.md/i.test(cmd) && /(>|\btee\b|\bsed\b|\bcp\b|\bmv\b|\btouch\b|Set-Content|Add-Content|Out-File|Copy-Item|Move-Item|writeFile)/i.test(text)) {
    deny("plan-verdict.md と review-verdict.md は、確認する AI だけが書けます。");
  }
  if (input.agent_id && STATE_WRITE.test(cmd)) deny("状態を変える state.js の命令は、/dev（進行役）だけが使えます。");
  if (input.agent_id && /tdd\.js["']?\s+(join|drop)\b/.test(cmd)) deny("別の作業場所のタスクを合流する・取りやめる命令（tdd.js join・drop）は、/dev（進行役）だけが使えます。");
  if (/\.ai-dev[\\/]+templates/i.test(cmd) && /(>|rm |del |mv |cp |sed |\btouch\b|Set-Content|Out-File|Remove-Item|Move-Item|Copy-Item)/i.test(text)) {
    deny("テンプレートの原本（.ai-dev/templates）は変更できません。");
  }
}

// ファイルの編集: state.json・テンプレート・.ai-dev/・自動で作るファイル・凍結した成果物・LOCK の範囲の書きかえを止め、コードの編集は TDD の段階で確かめる。
function checkEdit(root, tool, ti) {
  const target = ti.file_path || ti.notebook_path;
  if (!target) return;
  // 実体のパスで比べる（別名のリンク経由で specs/ や .ai-dev/ を書けないように）。
  const abs = c.realPath(path.resolve(root, c.fromMsys(target)));
  const p = c.paths(root);
  const rel = c.relFromRoot(root, abs);
  if (c.norm(abs) === c.norm(p.state) || /^\.ai-dev\/state\.json$/i.test(rel)) {
    deny("state.json を直接編集しないでください。scripts/state.js を使ってください（承認はフックだけが記録します）。");
  }
  if (c.norm(abs).startsWith(c.norm(p.templates) + "/")) deny("テンプレートの原本（.ai-dev/templates）は変更できません。");
  // .ai-dev/ の中には、AI はファイルを置けない（スクリプトを置いて node で動かす、という抜け道を防ぐ）。
  if (/^\.ai-dev(\/|$)/i.test(rel)) deny(fences.aiDevKind(rel));
  if (c.norm(abs) === c.norm(p.pathMd) || /^PATH\.md$/i.test(rel)) deny("PATH.md は state.json から自動で作られます。編集しないでください。");

  if (/^specs\/\d{3}-[^/]+\/(trace|acceptance|review-checks|amendments)\.md$/i.test(rel)) deny("trace.md・acceptance.md・review-checks.md・amendments.md は自動で作られます。編集しないでください。");

  const um = rel.match(/^specs\/(\d{3}-[^/]+)\/(ui|design)\.md$/i);
  const ud = rel.match(/^specs\/(\d{3}-[^/]+)\/(ui|design)\/.+/i);
  if (um || ud) return checkUiEdit(root, tool, ti, abs, (um || ud)[1], um ? `${um[2].toLowerCase()}.md` : null);

  // 質問集: AI が質問を減らして先へ進めないように、書きかえるたびに人の許可を求める（人が自分で編集するのは自由）。
  if (c.norm(abs) === c.norm(c.realPath(projectPath(root)))) askHuman("質問集（AI が人に聞くことの一覧）を書きかえようとしています。変更の中身を見て、よければ許可してください。");

  const info = c.phaseFileInfo(root, abs);
  if (!info) return checkTddEdit(root, abs);
  const state = c.loadState(root);
  const f = state.features[info.featureId];
  if (!f) deny(`${info.featureId} は state.json にありません。scripts/state.js new で機能を作ってください。`);
  if (f.approved.includes(info.phase)) {
    deny(`specs/${info.featureId}/${c.PHASE_FILES[info.phase]} は承認済みなので凍結されています。直すには、人が「差し戻し」を選ぶ必要があります。`);
  }
  // 要件定義は、spec を承認するまで直せる（まとめて承認するため）。
  const stillOpen = info.phase === "requirements" && f.phase === "spec" && f.status !== "paused";
  if (!stillOpen && (f.phase !== info.phase || f.status !== "in_progress")) {
    deny(`今は ${c.PHASE_LABELS[f.phase]} の工程（${c.statusLabel(f.status)}）です。${c.PHASE_LABELS[info.phase]} の成果物はまだ書けません。`);
  }
  const after = simulate(tool, abs, ti);
  if (after === null) return;
  const r = gate.lockResult(root, info.featureId, c.PHASE_FILES[info.phase], after);
  if (!r.ok) deny(r.reason);
}

// UI設計の成果物（ui.md とモック）: UI設計の流れが作業中のときだけ書ける。承認後は凍結。
function checkUiEdit(root, tool, ti, abs, id, docName) {
  const f = c.loadState(root).features[id];
  if (!f) deny(`${id} は state.json にありません。scripts/state.js new で機能を作ってください。`);
  if (f.ui && f.ui.status === "approved") {
    deny("ui.md とモックは承認済みなので凍結されています。直すには、人が差し戻しで戻り先に ui を選ぶ必要があります。");
  }
  if (!f.ui || f.ui.status !== "in_progress") deny("UI設計の流れが始まっていません（state.js ui start）。");
  if (!docName) return;
  const after = simulate(tool, abs, ti);
  if (after === null) return;
  const r = gate.lockResult(root, id, docName, after);
  if (!r.ok) deny(r.reason);
}

// 製品コードとテストの編集を、工程と TDD の段階に合わせて止める。
//   作業中の機能があって、実装の工程（作業中）でない → 書けない
//   タスクを始めていない → どのコードも書けない / red → テストだけ / green・refactor → テスト以外だけ
function checkTddEdit(root, abs) {
  const rel = c.relFromRoot(root, abs);
  if (rel.startsWith("..") || path.isAbsolute(rel) || tdd.isIgnored(rel)) return;
  const state = c.loadState(root);
  // 別の作業場所（レーン）では、そこで始めたタスクの段階で確かめる。成果物は、本体のものを見る。
  const lane = tdd.laneDir(root);
  const featureId = tdd.currentFeature(state, lane);
  const f = featureId && state.features[featureId];
  // 作業中の機能がない（または完了した）ときは、工程の外なので止めない。
  if (!f || f.status === "done") return;
  if (["review", "acceptance"].includes(f.phase) && f.status === "in_progress") {
    deny(`今は${c.PHASE_LABELS[f.phase]}の工程です。コードとテストは直せません。直す必要があるなら、指摘に書き、人が「差し戻し」を選んだあとに implement で直します。`);
  }
  if (f.phase !== "implement" || f.status !== "in_progress") {
    deny(`今は${c.PHASE_LABELS[f.phase] || f.phase}の工程（${c.statusLabel(f.status)}）です。製品コードとテスト（${rel}）は、実装の工程を始めてから（state.js start）書きます。成果物は specs/、メモは docs/ に書いてください。`);
  }
  if (!f.tdd) deny("TDD の記録がありません。state.js start で実装の工程を始め直してください。");
  const id = tdd.activeTask(f, lane);
  // 人がフローに AI の作業を足しているときは、タスクの合間に文書を書ける。
  if (!id && flow.allowsDoc(f, rel)) return;
  if (!id) deny("実装の工程では、タスクを始めてからコードを書きます。node tdd.js status で着手できるタスクを確かめ、node tdd.js start <タスクID> で始めてください。");
  if (f.tdd[id].stuck) deny(`${id} は3回続けて失敗したので止まっています。[retry:${c.featureNumber(featureId)}] の質問で、人に聞いてください。`);
  const step = f.tdd[id].step;
  const task = tdd.allTasks(lane ? c.mainRoot(root) : root, featureId, f).find((t) => t.id === id);
  const isTest = tdd.isTestFile(rel, task ? task.testFiles : []);
  // conftest.py はテストの土台。tasks.md の「テストのファイル」に書いたタスクの red の段階でだけ直せる（green でモンキーパッチしてテストを弱めないように）。
  if (tdd.isConftest(rel) && !(task && task.testFiles.some((t) => t.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase() === rel.toLowerCase()))) {
    deny(`${rel} はテストの土台なので、ふだんは編集できません。必要なら、tasks.md の「テストのファイル」に書いた（または add-fix --test で指定した）タスクの red の段階で直します。`);
  }
  if (step === "red" && !isTest) {
    deny(`${id} は red の段階です。今はテストだけを書きます（${rel} は製品コードです）。テストが失敗することを node tdd.js red で確かめてから、green で製品コードを書きます。`);
  }
  if (step !== "red" && isTest) {
    deny(`${id} は ${step} の段階です。テスト（${rel}）は書き換えられません。テストを直す必要があるなら、green・refactor の段階で node tdd.js back --reason "…" を使って red に戻ってください。`);
  }
}

// 変更後の内容を組み立てる。組み立てられないとき（old_string が見つからないなど）は null（ツール自身が失敗する）。
function simulate(tool, abs, ti) {
  if (tool === "Write") return ti.content || "";
  if (tool !== "Edit" && tool !== "MultiEdit") return null;
  if (!fs.existsSync(abs)) return null;
  let text = toLf(fs.readFileSync(abs, "utf8"));
  const edits = tool === "Edit" ? [ti] : ti.edits || [];
  for (const e of edits) {
    const oldS = toLf(e.old_string || "");
    const newS = toLf(e.new_string || "");
    if (!oldS || !text.includes(oldS)) return null;
    if (e.replace_all) text = text.split(oldS).join(newS);
    else {
      const i = text.indexOf(oldS);
      text = text.slice(0, i) + newS + text.slice(i + oldS.length);
    }
  }
  return text;
}

process.on("uncaughtException", (err) => failClosed(null, err));
process.on("unhandledRejection", (err) => failClosed(null, err));
main().catch((err) => failClosed(null, err));
