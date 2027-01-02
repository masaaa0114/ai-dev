// フロー（機能が通るステップの並び）。もとからあるステップは、柵とスクリプトが確かめる順番そのものなので変えられない。
// 人は、管理画面で、その間にステップ（人か AI の作業・人の承認）を足せる。足したステップが終わるまで、次の工程へ進めない。
// 足したステップは state.json の features[id].flow に、終わった記録は flow_done に残す。
const c = require("./common");

// 画面の左に並べる6つのフェーズと、ai-dev の工程の対応。
const GROUPS = [
  { name: "要望", phases: ["request"] },
  { name: "仕様", phases: ["requirements", "spec"] },
  { name: "設計", phases: ["plan", "tasks"] },
  { name: "実装", phases: ["implement"] },
  { name: "レビュー", phases: ["review"] },
  { name: "受け入れ", phases: ["acceptance"] },
];

// もとからあるステップ。phase は ai-dev の工程、kind は step（作業）・approve（人の承認）・branch（分かれ道）。
const BASE = [
  ["a1", "request", "要望書を書く", "人", "step"],
  ["a2", "request", "要望の承認", "人", "approve"],
  ["b1", "requirements", "要件定義", "AI", "step"],
  ["b2", "spec", "画面がある？", "AI", "branch", { skip: "b4" }],
  ["b3", "spec", "UI設計", "AI", "step"],
  ["b4", "spec", "仕様を書く", "AI", "step"],
  ["b5", "spec", "仕様の承認", "人", "approve"],
  ["c1", "plan", "実装計画", "AI", "step"],
  ["c2", "plan", "別のAIが確認", "AI", "step"],
  ["c3", "plan", "高リスク？", "機械", "branch", { skip: "c5" }],
  ["c4", "plan", "計画の承認", "人", "approve"],
  ["c5", "tasks", "タスク分け", "AI", "step"],
  ["d1", "implement", "失敗するテスト", "AI", "step"],
  ["d2", "implement", "テストを通す", "AI", "step"],
  ["d3", "implement", "コードを整える", "AI", "step"],
  ["d4", "implement", "合否の判定", "機械", "step"],
  ["e1", "review", "機械チェック", "機械", "step"],
  ["e2", "review", "別のAIが確認", "AI", "step"],
  ["e3", "review", "合格？", "機械", "branch", { back: "d1" }],
  ["e4", "review", "レビューの承認", "人", "approve"],
  ["f1", "acceptance", "動きを確かめる", "人", "step"],
  ["f2", "acceptance", "受け入れの承認", "人", "approve"],
  ["f3", "acceptance", "PRの説明を作る", "機械", "step"],
  ["f4", "acceptance", "マージ", "人", "step"],
].map(([id, phase, title, who, kind, x]) => ({ id, phase, title, who, kind, ...(x || {}) }));

const TITLE_MAX = 40;
const EXTRA_MAX = 30;

// 工程が入るフェーズの番号（0〜5）。
function groupOf(phase) {
  return GROUPS.findIndex((g) => g.phases.includes(phase));
}

// その機能に足されたステップ。
function extras(f) {
  return (f && f.flow) || [];
}

// 足したステップが終わっているか。
function isDone(f, id) {
  return !!(f.flow_done && f.flow_done[id]);
}

// 足したステップを after の後ろに置いたとき、どの工程を終える前に済ませるか。置けない場所なら null。
// 承認の後ろなら、承認した時点で工程が進むので、次の工程。ほかは、その工程の中（実装の最後に足した作業を、ファイルを書けないレビューに回さないように）。
function gatePhase(after) {
  const i = BASE.findIndex((b) => b.id === after);
  // 受け入れの承認のあとは、ai-dev が止められる所がない。
  if (i < 0 || i >= BASE.findIndex((b) => b.id === "f2")) return null;
  return BASE[BASE[i].kind === "approve" ? i + 1 : i].phase;
}

// もとからのステップの間に、足したステップをはさんだ並び。
function order(f) {
  const own = extras(f);
  return BASE.flatMap((b) => [b, ...own.filter((x) => x.after === b.id).map((x) => ({ ...x, extra: true, phase: b.phase, gate: gatePhase(b.id) }))]);
}

// 工程 phase を終える前に済ませるステップのうち、まだのもの。
function pending(f, phase) {
  return extras(f).filter((x) => gatePhase(x.after) === phase && !isDone(f, x.id));
}

// 足したステップが残っていて、工程 phase を終えられない理由。なければ null。
function blocker(f, phase) {
  const left = pending(f, phase);
  if (!left.length) return null;
  const how = (x) => (x.who === "人" ? `人に確かめる（画面が開いていれば state.js ask step ${x.id}、なければ [step:<番号>:${x.id}] の質問）` : `終わったら state.js step ${x.id} --note "やったこと"`);
  return `人がフローに足したステップが、まだ終わっていません。\n- ${left.map((x) => `${x.id}「${x.title}」（${x.who}）: ${how(x)}`).join("\n- ")}`;
}

// 人が足した AI の作業のために、rel を書いてよいか。実装の工程で、文書（.md）だけ。AI への指示のファイルは書けない。
function allowsDoc(f, rel) {
  const r = rel.replace(/\\/g, "/").toLowerCase();
  if (f.phase !== "implement" || f.status !== "in_progress") return false;
  if (!r.endsWith(".md") || /(^|\/)(\.[^/]+\/|(claude|agents|gemini|skill)(\.local)?\.md$)/.test(r)) return false;
  return pending(f, "implement").some((x) => x.who === "AI");
}

// 足したステップを、終わったものとして記録する。
function finish(f, id, by, note) {
  f.flow_done = { ...(f.flow_done || {}), [id]: { at: new Date().toISOString(), by, note: note || "" } };
}

// 工程 back に戻ったとき、その工程から後ろの足したステップを、やり直しにする。
function reopen(f, back) {
  if (!f.flow_done) return;
  const i = c.PHASES.indexOf(back);
  for (const x of extras(f)) if (c.PHASES.indexOf(gatePhase(x.after)) >= i) delete f.flow_done[x.id];
}

// 画面から届いた並びを確かめ、保存する形にする。だめなら例外。f があれば、もう過ぎた所は変えさせない。
function validate(list, f) {
  if (!Array.isArray(list) || list.length > EXTRA_MAX) throw new Error(`足せるステップは ${EXTRA_MAX}個までです。`);
  const seen = new Set();
  const out = list.map((x) => {
    const title = String((x && x.title) || "").replace(/\s+/g, " ").trim();
    if (!x || !/^x\d{1,4}$/.test(x.id) || seen.has(x.id)) throw new Error("ステップの番号が正しくありません。");
    seen.add(x.id);
    if (!title || [...title].length > TITLE_MAX) throw new Error(`ステップの名前は、1〜${TITLE_MAX}文字で書いてください。`);
    if (!gatePhase(x.after)) throw new Error(`「${title}」は、受け入れの承認より前に置いてください。`);
    const kind = x.kind === "approve" ? "approve" : "step";
    return { id: x.id, after: x.after, title, kind, who: kind === "approve" ? "人" : x.who === "人" ? "人" : "AI" };
  });
  if (f) {
    const now = f.status === "done" ? c.PHASES.length : c.PHASES.indexOf(f.phase);
    const closed = (x) => isDone(f, x.id) || c.PHASES.indexOf(gatePhase(x.after)) < now;
    const same = (a, b) => a && b && ["after", "title", "kind", "who"].every((k) => a[k] === b[k]);
    for (const x of extras(f)) if (closed(x) && !same(x, out.find((y) => y.id === x.id))) throw new Error(`「${x.title}」は、もう過ぎた所なので変えられません。`);
    for (const x of out) if (closed(x) && !same(x, extras(f).find((y) => y.id === x.id))) throw new Error(`「${x.title}」は、もう過ぎた所には足せません。`);
  }
  return out;
}

module.exports = { GROUPS, BASE, groupOf, extras, isDone, gatePhase, order, pending, blocker, allowsDoc, finish, reopen, validate };
