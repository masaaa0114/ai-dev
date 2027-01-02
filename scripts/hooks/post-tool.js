// PostToolUse（AskUserQuestion）: 人が選んだ答えを state.json に記録する。
// 承認を書けるのは、このフックと、人が開いた管理画面（lib/panel-server.js）だけ。記録の中身は、どちらも lib/decide.js。
const c = require("../lib/common");
const verdict = require("../lib/verdict");
const features = require("../lib/features");
const { apply, applyRetry, applyRewind, applyStep, classify } = require("../lib/decide");
const { readInput, addContext, logError } = require("../lib/hookio");

const APPROVE_MARK = /\[approve:(\d{3}):([a-z]+)\]/;
const REWIND_MARK = /\[rewind:(\d{3})\]/;
const RETRY_MARK = /\[retry:(\d{3})\]/;
const STEP_MARK = /\[step:(\d{3}):(x\d+)\]/;

// フックの入口。AskUserQuestion の答えを、質問の印（[approve]・[rewind]・[retry]・[step]）ごとに記録する。ほかのツールなら、確認役の判定を記録する。
async function main() {
  const input = await readInput();
  if (input.tool_name !== "AskUserQuestion") return recordVerdict(input);
  if (input.agent_id) return;
  const root = c.findProjectRoot(input.cwd);
  if (!root) return;
  try {
    const ti = input.tool_input || {};
    const answers = extractAnswers(input);
    // ほかの作業場所のタスクの記録と、書きこみが重ならないようにする（終わると自動で放す）。
    c.lockState(root);
    const state = c.loadState(root);
    const notes = [];
    for (const q of ti.questions || []) {
      const answer = pickAnswer(answers, q);
      if (typeof answer !== "string") continue;
      const retry = (q.question || "").match(RETRY_MARK);
      if (retry) {
        notes.push(applyRetry(state, retry[1], answer, q.question));
        continue;
      }
      const st = (q.question || "").match(STEP_MARK);
      if (st) {
        notes.push(applyStep(state, st[1], st[2], answer));
        continue;
      }
      const rw = (q.question || "").match(REWIND_MARK);
      if (rw) {
        notes.push(applyRewind(root, state, rw[1], answer));
        continue;
      }
      const m = (q.question || "").match(APPROVE_MARK);
      if (!m) continue;
      if (features.isMark(m[1], m[2])) {
        notes.push(features.record(root, state, classify(answer), answer));
        continue;
      }
      notes.push(apply(root, state, m[1], m[2], answer));
    }
    if (notes.length === 0) return;
    c.saveState(root, state);
    addContext("PostToolUse", notes.join("\n"));
  } catch (err) {
    logError(root, err);
  }
}

// 人の答えを集める。answers（質問の文 → 答え）のほか、答えが文章で返る形
// （tool_response が文字列、または response・result・content に "質問"="答え" が並ぶ）も読む。
// 文章の中の "質問"="答え" の形だけを読み、それ以外の文章を答えとはみなさない。
function extractAnswers(input) {
  const ti = input.tool_input || {};
  const tr = input.tool_response;
  const out = {};
  const merge = (obj) => {
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return;
    for (const [k, v] of Object.entries(obj)) if (!(k in out)) out[k] = v;
  };
  if (tr && typeof tr === "object") merge(tr.answers);
  const texts = [];
  if (typeof tr === "string") texts.push(tr);
  if (tr && typeof tr === "object") {
    for (const k of ["response", "result", "content", "text"]) {
      const v = tr[k];
      if (typeof v === "string") texts.push(v);
      else if (Array.isArray(v)) for (const x of v) if (x && typeof x.text === "string") texts.push(x.text);
    }
  }
  for (const t of texts) {
    for (const m of t.matchAll(/"((?:[^"\\]|\\.)+)"\s*=\s*"((?:[^"\\]|\\.)*)"/g)) {
      if (!(m[1] in out)) out[m[1]] = m[2];
    }
  }
  merge(ti.answers);
  return out;
}

// 質問の文で引く（見つからなければ header）。複数選択の答え（配列）は、最初の1つを使う。
function pickAnswer(answers, q) {
  let a = answers[q.question];
  if (a === undefined && q.header) a = answers[q.header];
  if (Array.isArray(a)) a = a.find((x) => typeof x === "string");
  if (a && typeof a === "object" && typeof a.label === "string") a = a.label;
  return typeof a === "string" ? a : undefined;
}

// 確認役の AI が判定を書いたら、その内容を記録する。
function recordVerdict(input) {
  const root = input.agent_id && c.findProjectRoot(input.cwd);
  if (!root) return;
  try {
    c.lockState(root);
    const state = c.loadState(root);
    if (verdict.record(root, state, (input.tool_input || {}).file_path, input.agent_type)) c.saveState(root, state);
  } catch (err) {
    logError(root, err);
  }
}

main();
