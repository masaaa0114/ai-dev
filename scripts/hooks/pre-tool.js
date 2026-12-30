// PreToolUse: ツールを使う前に止めるガードレール。
// 1) どのプロジェクトでも必ず効く柵（lib/fences.js）。.ai-dev/ がなくても動く。
// 2) .ai-dev/ があるプロジェクトだけの柵（承認・LOCK・TDD）。
// 柵の中でエラーが起きたり、入力が読めなかったりしたら、通さずに止める（fail-closed）。
const fs = require("fs");
const path = require("path");
const c = require("../lib/common");
const { render, checkLock, toLf } = require("../lib/lock");
const trace = require("../lib/trace");
const tdd = require("../lib/tdd");
const review = require("../lib/review");
const verdict = require("../lib/verdict");
const { checkRequestDoc } = require("../lib/request-check");
const { questionErrors, projectPath } = require("../lib/questions");
const { readInput, deny, askHuman, logError } = require("../lib/hookio");
const fences = require("../lib/fences");
const features = require("../lib/features");

const APPROVE_MARK = /\[approve:(\d{3}):([a-z]+)\]/;
const REWIND_MARK = /\[rewind:(\d{3})\]/;
const RETRY_MARK = /\[retry:(\d{3})\]/;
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
  const rewinds = (ti.questions || []).filter((q) => REWIND_MARK.test(q.question || ""));
  const marked = (ti.questions || []).filter((q) => APPROVE_MARK.test(q.question || ""));
  const retries = (ti.questions || []).filter((q) => RETRY_MARK.test(q.question || ""));
  if (rewinds.length + marked.length + retries.length === 0) return;
  if (ti.answers && Object.keys(ti.answers).length > 0) {
    deny("承認の質問に、答え（answers）が最初から入っています。answers は空のまま、人に選んでもらってください。");
  }
  if (input.agent_id) deny("承認の質問を出せるのは /dev（メインのセッション）だけです。");
  const state = c.loadState(root);
  // 戻り先の質問: レビュー・受け入れから差し戻した直後のときだけ出せる。
  for (const q of rewinds) {
    const num = q.question.match(REWIND_MARK)[1];
    const id = Object.keys(state.features).find((k) => k.startsWith(num + "-"));
    const f = id && state.features[id];
    if (!f) deny(`機能 ${num} は state.json にありません。`);
    if (!f.rewind_pending) deny(`${id} は、レビュー・受け入れからの差し戻しの直後ではないので、戻り先は聞けません。`);
  }
  for (const q of marked) {
    const [, num, phase] = q.question.match(APPROVE_MARK);
    if (features.isMark(num, phase)) {
      checkFeatureListApproval(root);
      continue;
    }
    const id = Object.keys(state.features).find((k) => k.startsWith(num + "-"));
    const f = id && state.features[id];
    if (!f) deny(`機能 ${num} は state.json にありません。`);
    // 差し戻しの直後は、戻り先を決めるまで承認を求めない（実装の「承認」で差し戻しを飛ばせないように）。
    if (f.rewind_pending) deny(`${id} は差し戻しの直後です。先に戻り先を人に聞いてください（[rewind:${num}] の質問）。`);
    if (phase === "ui" || phase === "design") {
      checkUiApproval(root, id, f);
      continue;
    }
    if (c.uiPending(f)) {
      deny(`UI設計が未承認です（状態: ${c.UI_LABELS[f.ui.status]}）。先に UI設計の流れを承認してください。`);
    }
    if (f.phase !== phase || f.status !== "in_progress") {
      deny(`${id} の今の工程は ${f.phase}（${c.statusLabel(f.status)}）です。${phase} の承認は求められません。`);
    }
    // 後で確かめる: 承認の直前に、成果物の LOCK の範囲をもう一度比べる（Bash で書き換えられた場合への対策）。
    const file = c.PHASE_FILES[phase];
    if (phase === "spec" && !f.approved.includes("requirements")) {
      const req = path.join(root, "specs", id, "requirements.md");
      const r = fs.existsSync(req) ? lockResult(root, id, "requirements.md", fs.readFileSync(req, "utf8")) : { ok: true };
      if (!r.ok) deny(`specs/${id}/requirements.md: ${r.reason}`);
    }
    if (file) {
      const doc = path.join(root, "specs", id, file);
      if (!fs.existsSync(doc)) deny(`成果物 specs/${id}/${file} がありません。`);
      const r = lockResult(root, id, file, fs.readFileSync(doc, "utf8"));
      if (!r.ok) deny(`specs/${id}/${file}: ${r.reason}`);
    }
    // 要望書: 空の欄や、あいまいな言葉・未決の言葉が残っていたら、承認を求められない（AI が補ったり仮定したりして進めないように）。
    if (phase === "request") {
      const r = checkRequestDoc(root, fs.readFileSync(path.join(root, "specs", id, file), "utf8"));
      if (!r.ok) deny(`要望書に、先へ進む前に人に確かめることが ${r.errors.length}件あります（state.js request-check で確かめられます）。\n- ${r.errors.join("\n- ")}`);
    }
    // トレース: 漏れ・リンク切れ・ID の重複などがあれば、承認を求められない（警告は止めない）。
    const t = trace.traceFeature(root, id, phase);
    if (t && t.errors.length) {
      deny(`トレースに問題が ${t.errors.length}件あります。直してから承認を求めてください（state.js trace で確かめられます）。\n- ${t.errors.join("\n- ")}`);
    }
    // 高リスクの実装計画: 別の AI の確認（plan-verdict.md）が、確認役の書いたもので、今の plan.md に対して合格していなければ、承認を求められない。
    if (phase === "plan") {
      const why = verdict.planBlocker(root, id, f);
      if (why) deny(why);
    }
    // review: 機械チェックの問題や未解決の blocker があっても質問は出せる（「差し戻し」を選べるように）。「承認」だけは post-tool.js が記録しない。
    if (phase === "acceptance") {
      if (!fs.existsSync(path.join(root, "specs", id, "acceptance.md"))) deny("acceptance.md がありません。state.js start で受け入れの工程を始め直してください。");
    }
    // 実装: すべてのタスクが red → green → refactor を終えていなければ、承認を求められない。
    // 未完了のタスクがあっても質問は出せる（「差し戻し」「一時中断」を選べるように）。「承認」だけは post-tool.js が記録しない。
    if (phase === "implement" && (!f.tdd || Object.keys(f.tdd).length === 0)) {
      deny("TDD の記録がありません。state.js start で実装の工程を始め直してください。");
    }
  }
}

// 機能台帳の承認の質問: 台帳があり、一覧に問題がないときだけ出せる。
function checkFeatureListApproval(root) {
  const text = features.read(root);
  if (!text) deny(`機能台帳（${features.REL}）がありません。state.js features start で作ってください。`);
  const { errors } = features.check(root, text);
  if (errors.length) deny(`機能台帳に、直すところが ${errors.length}件あります（state.js features で確かめられます）。\n- ${errors.join("\n- ")}`);
}

// UI設計の承認の質問: UI設計の流れが作業中で、成果物とトレースに問題がないときだけ出せる。
function checkUiApproval(root, id, f) {
  if (!f.ui || f.ui.status !== "in_progress") {
    deny("UI設計の流れが作業中ではないため、承認は求められません（state.js ui start）。");
  }
  const name = c.featureFile(root, id, "ui.md");
  const doc = path.join(root, "specs", id, name);
  if (!fs.existsSync(doc)) deny(`成果物 specs/${id}/${name} がありません。`);
  const r = lockResult(root, id, name, fs.readFileSync(doc, "utf8"));
  if (!r.ok) deny(`specs/${id}/${name}: ${r.reason}`);
  const asked = questionErrors(root, fs.readFileSync(doc, "utf8"), "ui");
  if (asked.length) deny(`UI設計に、先に人に確かめることがあります（state.js questions ui で確かめられます）。\n- ${asked.join("\n- ")}`);
  const t = trace.traceFeature(root, id, f.phase);
  if (t && t.errors.length) {
    deny(`トレースに問題が ${t.errors.length}件あります。直してから承認を求めてください（state.js trace で確かめられます）。\n- ${t.errors.join("\n- ")}`);
  }
}

// サブエージェントが使ってよい state.js の命令は、見るだけのもの（show・trace）。
const STATE_WRITE = /state\.js["']?\s+(features\s+start|new|start|note|switch|rewind|amend|ui|verify|advance|risk|fix|pr)\b/;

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
  const r = lockResult(root, info.featureId, c.PHASE_FILES[info.phase], after);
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
  const r = lockResult(root, id, docName, after);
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

// 成果物の中身が、テンプレートの LOCK の範囲を守っているかを確かめる。テンプレートがなければ通す。
function lockResult(root, featureId, file, doc) {
  const tpl = path.join(c.paths(root).templates, file);
  if (!fs.existsSync(tpl)) return { ok: true };
  const rendered = render(fs.readFileSync(tpl, "utf8"), { NNN: c.featureNumber(featureId), feature: featureId });
  return checkLock(rendered, doc);
}

process.on("uncaughtException", (err) => failClosed(null, err));
process.on("unhandledRejection", (err) => failClosed(null, err));
main().catch((err) => failClosed(null, err));
