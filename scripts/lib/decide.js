// 人の答え（承認・修正・差し戻し・一時中断・戻り先・再開・足したステップ）を state に記録する。
// 呼ぶのは、ターミナルの質問の答えを受け取るフック（hooks/post-tool.js）と、人が開いた管理画面（lib/panel-server.js）だけ。
// どちらから答えても、同じ条件で確かめて、同じ形で残す。
const fs = require("fs");
const path = require("path");
const c = require("./common");
const trace = require("./trace");
const verdict = require("./verdict");
const flow = require("./flow");

// 承認の質問（[approve:NNN:工程]）への答えを記録する。承認なら次の工程へ、差し戻しなら前の工程へ戻す。承認できない状態なら記録しない。
function apply(root, state, num, phase, answer) {
  const id = Object.keys(state.features).find((k) => k.startsWith(num + "-"));
  const f = id && state.features[id];
  if (!f) return `[ai-dev] 機能 ${num} が見つからないため、記録しませんでした。`;
  if (phase === "ui" || phase === "design") return applyUi(root, id, f, answer);
  const decision = classify(answer);
  const label = c.PHASE_LABELS[phase];

  // 質問が出ている間に、ほかの所（管理画面など）で先に答えが記録されていたら、二重に記録しない。
  if (decision === "approve" && f.approved.includes(phase) && f.phase !== phase) {
    return `[ai-dev] ${id} の${label}は、もう「承認」として記録されています。今の工程: ${c.PHASE_LABELS[f.phase]}。`;
  }
  // 「承認」を記録できないときは、履歴にも残さず、状態（rewind_pending など）も変えない。
  if (decision === "approve" && phase === "implement") {
    const left = Object.keys(f.tdd || {}).filter((t) => f.tdd[t].step !== "done");
    if (left.length || !f.tdd || Object.keys(f.tdd).length === 0) {
      return `[ai-dev] ${id} の実装は、まだ終わっていないタスク（${left.join("・") || "記録なし"}）があるため、「承認」は記録していません。続けて進めるか、人に「差し戻し」「一時中断」を選んでもらってください。`;
    }
  }
  if (decision === "approve" && (phase === "review" || phase === "acceptance")) {
    const why = require("./review").approvalBlocker(root, id, f, phase);
    if (why) return `[ai-dev] ${id}: ${why}`;
  }
  if (decision === "approve" && phase === "request") {
    const doc = path.join(root, "specs", id, c.PHASE_FILES.request);
    const r = fs.existsSync(doc) ? require("./request-check").checkRequestDoc(root, fs.readFileSync(doc, "utf8")) : { ok: false, errors: ["request.md がありません。"] };
    if (!r.ok) return `[ai-dev] ${id}: 要望書の「承認」は記録できません。先に人に確かめてください。\n- ${r.errors.join("\n- ")}`;
  }
  if (decision === "approve" && phase === "plan") {
    const why = verdict.planBlocker(root, id, f);
    if (why) return `[ai-dev] ${id}: 実装計画の「承認」は記録できません: ${why}`;
  }
  if (decision === "approve") {
    const why = flow.blocker(f, phase);
    if (why) return `[ai-dev] ${id}: ${label}の「承認」は記録できません: ${why}`;
  }
  // ここから先は、答えを記録する。
  f.history.push({ at: new Date().toISOString(), phase, decision, answer });
  delete f.rewind_pending;
  if (decision === "approve") {
    // spec の承認は、要件定義もまとめて承認する。
    if (phase === "spec" && !f.approved.includes("requirements")) f.approved.push("requirements");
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
    // 受け入れで見つかる不具合は、コードの直しが多いので、レビューではなく実装に戻す。
    const prev = phase === "acceptance" ? "implement" : c.prevPhase(phase);
    const back = prev || phase;
    const i = c.PHASES.indexOf(back);
    f.approved = f.approved.filter((p) => c.PHASES.indexOf(p) < i);
    // 実装より前に戻ると、タスク表が変わりうるので TDD の記録は作り直す。
    if (i < c.PHASES.indexOf("implement")) delete f.tdd;
    flow.reopen(f, back);
    f.phase = back;
    f.status = "in_progress";
    delete f.review_check;
    // レビュー・受け入れからの差し戻しは、原因によって戻り先が変わる。人に戻り先を聞く。
    const askWhere = phase === "review" || phase === "acceptance";
    if (askWhere) f.rewind_pending = true;
    const ask = askWhere ? `続けて、戻り先を人に聞いてください（質問の先頭に [rewind:${num}] を付け、options は implement／tasks／spec／requirements／ui）。` : "";
    return `[ai-dev] ${id} の${label}を「差し戻し」として記録しました。${c.PHASE_LABELS[back]}の工程に戻り、凍結を解きました。${ask}理由と没案を、戻った工程の成果物の決定ログに書いてください。`;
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

// 3回失敗して止まったあと、人が「続ける」を選んだら、もう一度だけ数え直す。
// 並べて進めているときは複数のタスクが止まりうるので、質問の文に書かれた ID のタスクを再開する。
function applyRetry(state, num, answer, question = "") {
  const id = Object.keys(state.features).find((k) => k.startsWith(num + "-"));
  const f = id && state.features[id];
  const all = Object.keys((f && f.tdd) || {}).filter((t) => f.tdd[t].stuck);
  if (!all.length) return "[ai-dev] 止まっているタスクはありません。";
  const named = all.filter((t) => c.mentionsId(question, t));
  if (all.length > 1 && named.length !== 1) return `[ai-dev] 止まっているタスクが複数あります（${all.join("・")}）。どれのことか分からないので、何も変えていません。質問の文にタスクの ID を1つだけ書いて、聞き直してください。`;
  const stuck = f.tdd[named[0] || all[0]];
  f.history.push({ at: new Date().toISOString(), phase: f.phase, decision: "retry", answer });
  if (!answer.trim().startsWith("続ける")) return `[ai-dev] 止まったままです（答え: ${answer}）。人の指示に従ってください。`;
  stuck.stuck = false;
  stuck.fails = 0;
  return `[ai-dev] ${id} のタスクを再開できます。前と違う直し方を試してください。`;
}

// UI設計の承認の答え。f.ui だけを変える（f.phase・f.approved・f.tdd・f.rewind_pending には触らない）。
function applyUi(root, id, f, answer) {
  if (!f.ui) return "[ai-dev] UI設計の流れが始まっていないため、記録しませんでした。";
  const doc = c.featureFile(root, id, "ui.md");
  const decision = classify(answer);
  f.history.push({ at: new Date().toISOString(), phase: "ui", decision, answer });
  if (decision === "approve") {
    f.ui.status = "approved";
    f.ui.approved_at = new Date().toISOString();
    const r = trace.traceFeature(root, id, f.phase);
    if (r) trace.writeTraceMd(root, id, f.phase, r);
    return `[ai-dev] ${id} の UI設計を「承認」として記録しました。${doc} とモックは凍結されました。${r ? "trace.md を更新しました。" : ""}`;
  }
  if (decision === "reject") return `[ai-dev] ${id} の UI設計を「差し戻し」として記録しました。案出しからやり直し、理由と没案を ${doc} の決定ログに書いてください。`;
  if (decision === "pause") {
    f.ui.status = "paused";
    return `[ai-dev] ${id} の UI設計を「一時中断」として記録しました。決定ログに中断の内容を残してください。`;
  }
  if (decision === "revise") return `[ai-dev] ${id} の UI設計は「修正」です。何を直すかを人に聞いてから直し、もう一度承認を求めてください。`;
  return `[ai-dev] ${id} の UI設計への答え「${answer}」は承認の選択肢ではないため、状態は変えていません。`;
}

// 差し戻したあとの「戻り先」の答え。implement なら今のまま、それより前なら、その工程に戻して承認を取り消す。
function applyRewind(root, state, num, answer) {
  const id = Object.keys(state.features).find((k) => k.startsWith(num + "-"));
  const f = id && state.features[id];
  if (!f) return `[ai-dev] 機能 ${num} が見つからないため、記録しませんでした。`;
  if (!f.rewind_pending) return `[ai-dev] ${id} は差し戻しの直後ではないため、戻り先は記録しませんでした。`;
  const picked = ["ui", "design", "requirements", "spec", "plan", "tasks", "implement"].find((p) => answer.trim().startsWith(p));
  const target = picked === "design" ? "ui" : picked; // design は改名前の名前
  if (!target) return `[ai-dev] ${id} の戻り先「${answer}」は選択肢ではないため、状態は変えていません。implement／tasks／spec／requirements／ui から選んでもらってください。`;
  if (target === "ui") {
    if (!f.ui) return `[ai-dev] ${id} は UI設計の流れを使っていないため、戻り先にできません。`;
    f.ui.status = "in_progress";
    f.ui.approved_at = null;
    delete f.rewind_pending;
    f.history.push({ at: new Date().toISOString(), phase: f.phase, decision: "rewind", answer });
    return `[ai-dev] ${id} の UI設計を再オープンしました。${c.featureFile(root, id, "ui.md")} とモックを直し、再び承認されるまで、ほかの承認は求められません。直したあと、指摘を直す修正タスクを足してください（add-fix）。`;
  }
  const i = c.PHASES.indexOf(target);
  delete f.rewind_pending;
  f.history.push({ at: new Date().toISOString(), phase: f.phase, decision: "rewind", answer });
  if (target !== "implement") {
    f.approved = f.approved.filter((p) => c.PHASES.indexOf(p) < i);
    f.phase = target;
    f.status = "in_progress";
    delete f.tdd;
    flow.reopen(f, target);
  }
  const next =
    target === "implement"
      ? '指摘ごとに node tdd.js add-fix --title "…" --ac <AC> --prevent "<同じ失敗を防ぐ仕組み>" で修正タスクを足し、red → green → refactor で直します。'
      : "その工程以降の承認を取り消し、凍結を解きました。理由と没案を、戻った工程の成果物の決定ログに書いてください。";
  return `[ai-dev] ${id} の戻り先を ${c.PHASE_LABELS[target]} として記録しました。${next}`;
}

// 人の答え（選択肢のラベル、または Other に打った文字）を分類する。打ち間違い・表記ゆれ（「差戻」「差戻し」「差し戻す」「中断」など）も受け付ける。
// 「承認」は、はっきり承認と言い切った答えだけを受け付ける。打ち消し（承認しない）や条件つき（承認しますが…）は other にして、状態を変えない。
const APPROVED = /^承認(します|する|です|でお願いします)?([（(](推奨|おすすめ|Recommended)[）)])?[。．.！!]*$/i;
const NEGATED = /^(差し?戻[しさ]?|戻さ|却下|一時中断|中断)(は|を)?(し|でき|出来)?(ない|ません|不可|不要)/;

// 人の答えを approve・reject・pause・revise・other に分ける。
function classify(answer) {
  const a = answer.trim().replace(/\s+/g, "");
  if (APPROVED.test(a)) return "approve";
  if (NEGATED.test(a)) return "other";
  if (/^(差し?戻し?|差し?戻す|戻す|却下|reject)/i.test(a)) return "reject";
  if (/^(一時中断|中断|ちゅうだん)/.test(a)) return "pause";
  if (a.startsWith("修正")) return "revise";
  return "other";
}

// 人が足したステップ（フローの画面で足した「人」の作業・承認）の答え。「済み」「承認」だけを、終わったものとして記録する。
function applyStep(state, num, stepId, answer) {
  const id = Object.keys(state.features).find((k) => k.startsWith(num + "-"));
  const f = id && state.features[id];
  const step = f && flow.extras(f).find((x) => x.id === stepId);
  if (!step) return `[ai-dev] 足したステップ ${stepId} が見つからないため、記録しませんでした。`;
  const decision = /^済み?[。！!]*$/.test(answer.trim()) ? "approve" : classify(answer);
  if (decision !== "approve") return `[ai-dev] ${id} のステップ「${step.title}」は、まだ終わっていません（答え: ${answer}）。人の指示に従ってください。`;
  flow.finish(f, stepId, "人", "");
  f.history.push({ at: new Date().toISOString(), phase: f.phase, decision: "step", answer, step: step.title });
  return `[ai-dev] ${id} のステップ「${step.title}」を、終わったものとして記録しました。続けて進めてください。`;
}

module.exports = { apply, applyRetry, applyRewind, applyStep, classify };
