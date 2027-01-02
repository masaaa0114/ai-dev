// 人に承認を求めてよい状態かの確認。だめなら理由の文、よければ null を返す。
// ターミナルの質問（hooks/pre-tool.js）・state.js ask・管理画面（lib/panel-server.js）が、同じ条件で確かめる。
const fs = require("fs");
const path = require("path");
const c = require("./common");
const { render, checkLock } = require("./lock");
const trace = require("./trace");
const verdict = require("./verdict");
const features = require("./features");
const flow = require("./flow");
const { checkRequestDoc } = require("./request-check");
const { questionErrors } = require("./questions");

// 成果物の中身が、テンプレートの LOCK の範囲を守っているかを確かめる。テンプレートがなければ通す。
function lockResult(root, featureId, file, doc) {
  const tpl = path.join(c.paths(root).templates, file);
  if (!fs.existsSync(tpl)) return { ok: true };
  const rendered = render(fs.readFileSync(tpl, "utf8"), { NNN: c.featureNumber(featureId), feature: featureId });
  return checkLock(rendered, doc);
}

// 成果物（工程のファイル・UI設計・要件定義）の承認を求めてよいか。
function approvalBlocker(root, state, id, phase) {
  const f = state.features[id];
  const num = c.featureNumber(id);
  // 差し戻しの直後は、戻り先を決めるまで承認を求めない（実装の「承認」で差し戻しを飛ばせないように）。
  if (f.rewind_pending) return `${id} は差し戻しの直後です。先に戻り先を人に聞いてください（[rewind:${num}] の質問）。`;
  if (phase === "ui" || phase === "design") return uiBlocker(root, id, f);
  if (c.uiPending(f)) return `UI設計が未承認です（状態: ${c.UI_LABELS[f.ui.status]}）。先に UI設計の流れを承認してください。`;
  if (f.phase !== phase || f.status !== "in_progress") return `${id} の今の工程は ${f.phase}（${c.statusLabel(f.status)}）です。${phase} の承認は求められません。`;
  // 人が足したステップが残っていたら、先に終える。
  const left = flow.blocker(f, phase);
  if (left) return left;
  // 後で確かめる: 承認の直前に、成果物の LOCK の範囲をもう一度比べる（Bash で書き換えられた場合への対策）。
  const file = c.PHASE_FILES[phase];
  const doc = file && path.join(root, "specs", id, file);
  if (phase === "spec" && !f.approved.includes("requirements")) {
    const req = path.join(root, "specs", id, "requirements.md");
    const r = fs.existsSync(req) ? lockResult(root, id, "requirements.md", fs.readFileSync(req, "utf8")) : { ok: true };
    if (!r.ok) return `specs/${id}/requirements.md: ${r.reason}`;
  }
  if (file) {
    if (!fs.existsSync(doc)) return `成果物 specs/${id}/${file} がありません。`;
    const r = lockResult(root, id, file, fs.readFileSync(doc, "utf8"));
    if (!r.ok) return `specs/${id}/${file}: ${r.reason}`;
  }
  // 要望書: 空の欄や、あいまいな言葉・未決の言葉が残っていたら、承認を求められない（AI が補ったり仮定したりして進めないように）。
  if (phase === "request") {
    const r = checkRequestDoc(root, fs.readFileSync(doc, "utf8"));
    if (!r.ok) return `要望書に、先へ進む前に人に確かめることが ${r.errors.length}件あります（state.js request-check で確かめられます）。\n- ${r.errors.join("\n- ")}`;
  }
  // トレース: 漏れ・リンク切れ・ID の重複などがあれば、承認を求められない（警告は止めない）。
  const why = traceBlocker(root, id, phase);
  if (why) return why;
  // 高リスクの実装計画: 別の AI の確認（plan-verdict.md）が、確認役の書いたもので、今の plan.md に対して合格していなければ、承認を求められない。
  if (phase === "plan") return verdict.planBlocker(root, id, f);
  // review・acceptance: 機械チェックの問題や未解決の blocker があっても質問は出せる（「差し戻し」を選べるように）。「承認」だけは decide.js が記録しない。
  if (phase === "acceptance" && !fs.existsSync(path.join(root, "specs", id, "acceptance.md"))) return "acceptance.md がありません。state.js start で受け入れの工程を始め直してください。";
  // 実装: 未完了のタスクがあっても質問は出せる（「差し戻し」「一時中断」を選べるように）。「承認」だけは decide.js が記録しない。
  if (phase === "implement" && (!f.tdd || Object.keys(f.tdd).length === 0)) return "TDD の記録がありません。state.js start で実装の工程を始め直してください。";
  return null;
}

// トレースに問題があるか。
function traceBlocker(root, id, phase) {
  const t = trace.traceFeature(root, id, phase);
  return t && t.errors.length ? `トレースに問題が ${t.errors.length}件あります。直してから承認を求めてください（state.js trace で確かめられます）。\n- ${t.errors.join("\n- ")}` : null;
}

// UI設計: UI設計の流れが作業中で、成果物とトレースに問題がないときだけ求められる。
function uiBlocker(root, id, f) {
  if (!f.ui || f.ui.status !== "in_progress") return "UI設計の流れが作業中ではないため、承認は求められません（state.js ui start）。";
  const name = c.featureFile(root, id, "ui.md");
  const doc = path.join(root, "specs", id, name);
  if (!fs.existsSync(doc)) return `成果物 specs/${id}/${name} がありません。`;
  const r = lockResult(root, id, name, fs.readFileSync(doc, "utf8"));
  if (!r.ok) return `specs/${id}/${name}: ${r.reason}`;
  const asked = questionErrors(root, fs.readFileSync(doc, "utf8"), "ui");
  if (asked.length) return `UI設計に、先に人に確かめることがあります（state.js questions ui で確かめられます）。\n- ${asked.join("\n- ")}`;
  return traceBlocker(root, id, f.phase);
}

// 機能台帳: 台帳があり、一覧に問題がないときだけ求められる。
function featureListBlocker(root) {
  const text = features.read(root);
  if (!text) return `機能台帳（${features.REL}）がありません。state.js features start で作ってください。`;
  const { errors } = features.check(root, text);
  return errors.length ? `機能台帳に、直すところが ${errors.length}件あります（state.js features で確かめられます）。\n- ${errors.join("\n- ")}` : null;
}

// 戻り先: レビュー・受け入れから差し戻した直後のときだけ聞ける。
function rewindBlocker(state, id) {
  return state.features[id].rewind_pending ? null : `${id} は、レビュー・受け入れからの差し戻しの直後ではないので、戻り先は聞けません。`;
}

// 止まったタスクの再開: 3回続けて失敗して止まっているときだけ聞ける。
function retryBlocker(state, id, task) {
  const e = (state.features[id].tdd || {})[task];
  return e && e.stuck ? null : `${task || "（タスクの ID なし）"} は止まっていないので、再開は聞けません。`;
}

// 人が足したステップ: 人がするステップで、まだ終わっていないときだけ聞ける。
function stepBlocker(state, id, stepId) {
  const f = state.features[id];
  const s = flow.extras(f).find((x) => x.id === stepId);
  if (!s) return `${id} に、足したステップ ${stepId} はありません。`;
  if (s.who !== "人") return `ステップ「${s.title}」は AI の作業です。終わったら state.js step ${stepId} で記録してください。`;
  return flow.isDone(f, stepId) ? `ステップ「${s.title}」は、もう終わっています。` : null;
}

module.exports = { lockResult, approvalBlocker, featureListBlocker, rewindBlocker, retryBlocker, stepBlocker };
