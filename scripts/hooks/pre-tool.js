// PreToolUse: ツールを使う前に止めるガードレール。
// .ai-dev/ がないプロジェクトでは何もしない。
const fs = require("fs");
const path = require("path");
const c = require("../lib/common");
const { render, checkLock, toLf } = require("../lib/lock");
const trace = require("../lib/trace");
const tdd = require("../lib/tdd");
const review = require("../lib/review");
const { readInput, deny, logError } = require("../lib/hookio");

const APPROVE_MARK = /\[approve:(\d{3}):([a-z]+)\]/;
const REWIND_MARK = /\[rewind:(\d{3})\]/;
const EDIT_TOOLS = ["Edit", "Write", "MultiEdit", "NotebookEdit"];

async function main() {
  const input = await readInput();
  const root = c.findProjectRoot(input.cwd);
  if (!root) return;
  try {
    const tool = input.tool_name;
    const ti = input.tool_input || {};
    if (tool === "AskUserQuestion") return checkApprovalQuestion(root, input, ti);
    if (tool === "Bash" || tool === "PowerShell") return checkCommand(ti.command || "", input);
    if (EDIT_TOOLS.includes(tool)) return checkEdit(root, tool, ti);
  } catch (err) {
    logError(root, err);
  }
}

// 承認の質問: 答えが先に埋まっていたら偽造とみなす。質問してよい状態かも確かめる。
function checkApprovalQuestion(root, input, ti) {
  const rewinds = (ti.questions || []).filter((q) => REWIND_MARK.test(q.question || ""));
  const marked = (ti.questions || []).filter((q) => APPROVE_MARK.test(q.question || ""));
  if (rewinds.length + marked.length === 0) return;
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
    const id = Object.keys(state.features).find((k) => k.startsWith(num + "-"));
    const f = id && state.features[id];
    if (!f) deny(`機能 ${num} は state.json にありません。`);
    if (f.phase !== phase || f.status !== "in_progress") {
      deny(`${id} の今の工程は ${f.phase}（${c.statusLabel(f.status)}）です。${phase} の承認は求められません。`);
    }
    // 後で確かめる: 承認の直前に、成果物の LOCK の範囲をもう一度比べる（Bash で書き換えられた場合への対策）。
    const file = c.PHASE_FILES[phase];
    if (file) {
      const doc = path.join(root, "specs", id, file);
      if (!fs.existsSync(doc)) deny(`成果物 specs/${id}/${file} がありません。`);
      const r = lockResult(root, id, file, fs.readFileSync(doc, "utf8"));
      if (!r.ok) deny(`specs/${id}/${file}: ${r.reason}`);
    }
    // トレース: 漏れ・リンク切れ・ID の重複などがあれば、承認を求められない（警告は止めない）。
    const t = trace.traceFeature(root, id, phase);
    if (t && t.errors.length) {
      deny(`トレースに問題が ${t.errors.length}件あります。直してから承認を求めてください（state.js trace で確かめられます）。\n- ${t.errors.join("\n- ")}`);
    }
    if (phase === "review") {
      const fresh = review.checkFresh(root, f);
      if (!fresh.ok) deny(`レビューの承認は求められません: ${fresh.reason}`);
      const open = review.listFindings(root, id).filter((x) => x.severity === "blocker" && review.unresolved(x));
      if (open.length) deny(`未解決の blocker があります: ${open.map((x) => x.id).join("・")}。直して「解決済み」にするか、人が「差し戻し」を選んでください。`);
    }
    if (phase === "acceptance") {
      const fresh = review.checkFresh(root, f);
      if (!fresh.ok) deny(`受け入れの承認は求められません: ${fresh.reason}`);
      if (!fs.existsSync(path.join(root, "specs", id, "acceptance.md"))) deny("acceptance.md がありません。state.js start で受け入れの工程を始め直してください。");
    }
    // 実装: すべてのタスクが red → green → refactor を終えていなければ、承認を求められない。
    if (phase === "implement") {
      const left = tdd.remaining(f);
      if (!f.tdd || Object.keys(f.tdd).length === 0) deny("TDD の記録がありません。state.js start で実装の工程を始め直してください。");
      if (left.length) deny(`まだ終わっていないタスクがあります: ${left.join("・")}（node tdd.js status で確かめられます）。`);
    }
  }
}

// AI の push を止める。git -C x push や sh -c "git push" のような書き方も拾う。
// git の後のオプション（-C 道 / -c 設定 / --xxx）を飛ばして、サブコマンドが push かを見る。
const GIT_PUSH = /\bgit(\.exe)?\s+((-C|-c)\s+("[^"]*"|'[^']*'|\S+)\s+|--[\w-]+(=\S+)?\s+)*push\b/;

// サブエージェントが使ってよい state.js の命令は、見るだけのもの（show・trace）。
const STATE_WRITE = /state\.js["']?\s+(new|start|note|switch)\b/;

function checkCommand(cmd, input) {
  if (GIT_PUSH.test(cmd)) deny("push は人だけが行います（AI の push は禁止）。");
  if (/\.ai-dev[\\/]+state\.json/i.test(cmd)) {
    deny("state.json を直接さわらないでください。scripts/state.js を使ってください（承認はフックだけが記録します）。");
  }
  if (input.agent_id && STATE_WRITE.test(cmd)) deny("状態を変える state.js の命令は、/dev（進行役）だけが使えます。");
  if (/\.ai-dev[\\/]+templates/i.test(cmd) && /(>|rm |del |mv |cp |sed |Set-Content|Out-File|Remove-Item|Move-Item|Copy-Item)/i.test(cmd)) {
    deny("テンプレートの原本（.ai-dev/templates）は変更できません。");
  }
}

function checkEdit(root, tool, ti) {
  const target = ti.file_path || ti.notebook_path;
  if (!target) return;
  const abs = path.resolve(root, target);
  const p = c.paths(root);
  if (c.norm(abs) === c.norm(p.state)) {
    deny("state.json を直接編集しないでください。scripts/state.js を使ってください（承認はフックだけが記録します）。");
  }
  if (c.norm(abs).startsWith(c.norm(p.templates) + "/")) deny("テンプレートの原本（.ai-dev/templates）は変更できません。");
  if (c.norm(abs) === c.norm(p.pathMd)) deny("PATH.md は state.json から自動で作られます。編集しないでください。");

  if (/^specs\/\d{3}-[^/]+\/(trace|acceptance|review-checks)\.md$/i.test(c.relFromRoot(root, abs))) deny("trace.md・acceptance.md・review-checks.md は自動で作られます。編集しないでください。");

  const info = c.phaseFileInfo(root, abs);
  if (!info) return checkTddEdit(root, abs);
  const state = c.loadState(root);
  const f = state.features[info.featureId];
  if (!f) deny(`${info.featureId} は state.json にありません。scripts/state.js new で機能を作ってください。`);
  if (f.approved.includes(info.phase)) {
    deny(`specs/${info.featureId}/${c.PHASE_FILES[info.phase]} は承認済みなので凍結されています。直すには、人が「差し戻し」を選ぶ必要があります。`);
  }
  if (f.phase !== info.phase || f.status !== "in_progress") {
    deny(`今は ${c.PHASE_LABELS[f.phase]} の工程（${c.statusLabel(f.status)}）です。${c.PHASE_LABELS[info.phase]} の成果物はまだ書けません。`);
  }
  const after = simulate(tool, abs, ti);
  if (after === null) return;
  const r = lockResult(root, info.featureId, c.PHASE_FILES[info.phase], after);
  if (!r.ok) deny(r.reason);
}

// 実装の工程: TDD の段階に合わないファイル編集を止める。
//   タスクを始めていない → どのコードも書けない / red → テストだけ / green・refactor → テスト以外だけ
function checkTddEdit(root, abs) {
  const rel = c.relFromRoot(root, abs);
  if (rel.startsWith("..") || tdd.isIgnored(rel)) return;
  const state = c.loadState(root);
  const f = state.current && state.features[state.current];
  if (f && ["review", "acceptance"].includes(f.phase) && f.status === "in_progress") {
    deny(`今は${c.PHASE_LABELS[f.phase]}の工程です。コードとテストは直せません。直す必要があるなら、指摘に書き、人が「差し戻し」を選んだあとに implement で直します。`);
  }
  if (!f || f.phase !== "implement" || f.status !== "in_progress" || !f.tdd) return;
  const id = tdd.activeTask(f);
  if (!id) deny("実装の工程では、タスクを始めてからコードを書きます。node tdd.js status で着手できるタスクを確かめ、node tdd.js start <タスクID> で始めてください。");
  const step = f.tdd[id].step;
  const task = tdd.allTasks(root, state.current, f).find((t) => t.id === id);
  const isTest = tdd.isTestFile(rel, task ? task.testFiles : []);
  if (step === "red" && !isTest) {
    deny(`${id} は red の段階です。今はテストだけを書きます（${rel} は製品コードです）。テストが失敗することを node tdd.js red で確かめてから、green で製品コードを書きます。`);
  }
  if (step !== "red" && isTest) {
    deny(`${id} は ${step} の段階です。テスト（${rel}）は書き換えられません。テストを直す必要があるなら、green の段階で node tdd.js back --reason "…" を使って red に戻ってください。`);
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

function lockResult(root, featureId, file, doc) {
  const tpl = path.join(c.paths(root).templates, file);
  if (!fs.existsSync(tpl)) return { ok: true };
  const rendered = render(fs.readFileSync(tpl, "utf8"), { NNN: c.featureNumber(featureId), feature: featureId });
  return checkLock(rendered, doc);
}

main();
