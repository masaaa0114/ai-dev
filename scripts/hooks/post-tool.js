// PostToolUse（AskUserQuestion）: 人が選んだ答えを state.json に記録する。
// 承認を書けるのは、このフックだけ。
const c = require("../lib/common");
const trace = require("../lib/trace");
const { readInput, addContext, logError } = require("../lib/hookio");

const APPROVE_MARK = /\[approve:(\d{3}):([a-z]+)\]/;

async function main() {
  const input = await readInput();
  if (input.tool_name !== "AskUserQuestion" || input.agent_id) return;
  const root = c.findProjectRoot(input.cwd);
  if (!root) return;
  try {
    const ti = input.tool_input || {};
    const answers = (input.tool_response && input.tool_response.answers) || ti.answers || {};
    const state = c.loadState(root);
    const notes = [];
    for (const q of ti.questions || []) {
      const m = (q.question || "").match(APPROVE_MARK);
      if (!m) continue;
      const answer = answers[q.question];
      if (typeof answer !== "string") continue;
      notes.push(apply(root, state, m[1], m[2], answer));
    }
    if (notes.length === 0) return;
    c.saveState(root, state);
    addContext("PostToolUse", notes.join("\n"));
  } catch (err) {
    logError(root, err);
  }
}

function apply(root, state, num, phase, answer) {
  const id = Object.keys(state.features).find((k) => k.startsWith(num + "-"));
  const f = id && state.features[id];
  if (!f) return `[ai-dev] 機能 ${num} が見つからないため、記録しませんでした。`;
  const decision = classify(answer);
  f.history.push({ at: new Date().toISOString(), phase, decision, answer });
  const label = c.PHASE_LABELS[phase];

  if (decision === "approve") {
    if (!f.approved.includes(phase)) f.approved.push(phase);
    const next = c.nextPhase(phase);
    f.phase = next || phase;
    f.status = next ? "not_started" : "done";
    f.resume_note = null;
    // 承認した時点のつながりを trace.md に残す（承認のコミットに入る）。
    const r = trace.traceFeature(root, id, phase);
    if (r) trace.writeTraceMd(root, id, phase, r);
    return `[ai-dev] ${id} の${label}を「承認」として記録しました。成果物は凍結されました。${r ? "trace.md を更新しました。" : ""}次の工程: ${next ? c.PHASE_LABELS[next] : "なし（完了）"}。`;
  }
  if (decision === "reject") {
    // 差し戻し: 1つ前の工程に戻り、その工程から後ろの承認を取り消す（凍結が解ける）。
    const prev = c.prevPhase(phase);
    const back = prev || phase;
    const i = c.PHASES.indexOf(back);
    f.approved = f.approved.filter((p) => c.PHASES.indexOf(p) < i);
    // 実装より前に戻ると、タスク表が変わりうるので TDD の記録は作り直す。
    if (i < c.PHASES.indexOf("implement")) delete f.tdd;
    f.phase = back;
    f.status = "in_progress";
    return `[ai-dev] ${id} の${label}を「差し戻し」として記録しました。${c.PHASE_LABELS[back]}の工程に戻り、凍結を解きました。理由と没案を、戻った工程の成果物の決定ログに書いてください。`;
  }
  if (decision === "pause") {
    f.status = "paused";
    return `[ai-dev] ${id} を「一時中断」として記録しました。scripts/state.js note で中断メモを残してください。`;
  }
  if (decision === "revise") {
    return `[ai-dev] ${id} の${label}は「修正」です。何を直すかを人に聞いてから直し、もう一度承認を求めてください。`;
  }
  return `[ai-dev] ${id} の${label}への答え「${answer}」は承認の選択肢ではないため、状態は変えていません。`;
}

function classify(answer) {
  const a = answer.trim();
  if (a.startsWith("承認")) return "approve";
  if (a.startsWith("差し戻し")) return "reject";
  if (a.startsWith("一時中断")) return "pause";
  if (a.startsWith("修正")) return "revise";
  return "other";
}

main();
