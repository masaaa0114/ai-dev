// 機能台帳（docs/features.md）の確認。複数の機能を作るとき、要望書の前に、全体の一覧と作る順番を人が承認するためのもの。
// 台帳は使わなくてもよい（機能が1つだけのとき）。使うなら、承認するまで state.js new で機能を作れない。
// 承認は state.json の feature_list に、承認した一覧の中身（ハッシュ）と一緒に残す。一覧を変えたら、承認し直す。
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const c = require("./common");
const { editBlock, parseTable } = require("./trace");
const { checkLock, toLf } = require("./lock");

const REL = "docs/features.md";
// 承認の質問の印は [approve:000:features]。機能の番号は 001 からなので、000 は重ならない。
const APPROVE_NUM = "000";
const APPROVE_PHASE = "features";
const HEADERS = ["名前", "できるようになること", "依存"];
const SLUG = /^[a-z0-9][a-z0-9-]*$/;

// 承認の質問の印が、機能台帳のものか。
function isMark(num, phase) {
  return num === APPROVE_NUM && phase === APPROVE_PHASE;
}

// 台帳を読む。ファイルがない、または ai-dev の台帳でない（EDIT:features の印がない、人が自由に書いた文書）なら null。
function read(root) {
  const file = path.join(root, REL);
  if (!fs.existsSync(file)) return null;
  const text = toLf(fs.readFileSync(file, "utf8"));
  return text.includes("<!-- EDIT:features -->") ? text : null;
}

// 決定ログを除いた中身のハッシュ。決定ログを書き足しただけでは、承認し直さなくてよい。
function hash(text) {
  const body = ["features", "out-of-scope", "shared"].map((n) => editBlock(text, n).trim()).join("\n--\n");
  return crypto.createHash("sha256").update(body).digest("hex");
}

// 一覧の行を { slug, goal, deps } にする。
function listItems(text) {
  return parseTable(editBlock(text, "features")).rows.map(([slug = "", goal = "", deps = ""]) => ({
    slug,
    goal,
    rawDeps: deps,
    deps: deps === "なし" ? [] : deps.split(/[、,\s]+/).filter(Boolean),
  }));
}

// 台帳を確かめ、{ items, errors } を返す。errors が空なら、承認を求めてよい。
function check(root, text) {
  const errors = [];
  const tpl = path.join(c.paths(root).templates, "features.md");
  if (fs.existsSync(tpl)) {
    const r = checkLock(fs.readFileSync(tpl, "utf8"), text);
    if (!r.ok) errors.push(r.reason);
  }
  const { headers } = parseTable(editBlock(text, "features"));
  if (headers.join("|") !== HEADERS.join("|")) {
    errors.push(`一覧の列は「${HEADERS.join("」「")}」の順にしてください。`);
    return { items: [], errors };
  }
  const items = listItems(text);
  if (!items.length) errors.push("一覧が空です。作りたい機能を人に聞いてください。");
  const above = new Set();
  for (const it of items) {
    const name = it.slug || "（名前なし）";
    if (!SLUG.test(it.slug)) errors.push(`${name}: 名前は英小文字・数字・ハイフンで書いてください（例: login）。`);
    if (above.has(it.slug)) errors.push(`${name}: 名前が重なっています。`);
    if (!it.goal) errors.push(`${name}: 「できるようになること」が空です。`);
    if (!it.rawDeps) errors.push(`${name}: 「依存」が空です。なければ「なし」と書いてください。`);
    // 依存は上の行だけにする。こうすると、上から順に作れて、依存の輪もできない。
    for (const d of it.deps) {
      if (above.has(d)) continue;
      errors.push(items.some((x) => x.slug === d) ? `${name}: 依存の ${d} は、${name} より上の行に置いてください。` : `${name}: 依存の ${d} が一覧にありません。`);
    }
    above.add(it.slug);
  }
  return { items, errors };
}

// 名前が slug の機能の ID（まだ作っていなければ null）。不具合を直す機能（--fix-of）は数えない。
function findId(state, slug) {
  return Object.keys(state.features).sort().reverse().find((id) => id.slice(4) === slug && !state.features[id].fix_of) || null;
}

// その機能が受け入れまで終わっているか。
function isDone(state, slug) {
  const id = findId(state, slug);
  return !!id && state.features[id].status === "done";
}

// 次に作れる機能（まだ作っていなくて、依存がすべて終わっているもののうち、いちばん上）。なければ null。
function nextItem(state, items) {
  return items.find((it) => !findId(state, it.slug) && it.deps.every((d) => isDone(state, d))) || null;
}

// 台帳が、今の中身のまま承認されているか。
function isApproved(state, text) {
  return !!(state.feature_list && state.feature_list.hash && state.feature_list.hash === hash(text));
}

// state.js new で slug の機能を作れない理由。作ってよければ null。台帳を使っていなければ、いつも null。
function newBlocker(root, state, slug) {
  const text = read(root);
  if (!text) {
    return state.feature_list && state.feature_list.hash ? `承認済みの機能台帳（${REL}）が、今のブランチにありません。台帳の入ったブランチに切り替えてから作ってください。` : null;
  }
  if (!isApproved(state, text)) return `機能台帳（${REL}）が未承認か、承認のあとに変わっています。先に人の承認を求めてください（[approve:${APPROVE_NUM}:${APPROVE_PHASE}] の質問）。`;
  const it = listItems(text).find((x) => x.slug === slug);
  if (!it) return `${slug} は機能台帳（${REL}）にありません。先に台帳に足し、人の承認を受けてください。`;
  const left = it.deps.filter((d) => !isDone(state, d));
  return left.length ? `${slug} は、先に ${left.join("・")} の受け入れまで終える必要があります（機能台帳の「依存」）。` : null;
}

// 承認の質問への答えを state に記録し、伝える文を返す。decision は post-tool.js の classify の結果。
function record(root, state, decision, answer) {
  const text = read(root);
  if (!text) return `[ai-dev] 機能台帳（${REL}）がないため、記録しませんでした。`;
  const r = check(root, text);
  if (decision === "approve" && r.errors.length) return `[ai-dev] 機能台帳の「承認」は記録できません。\n- ${r.errors.join("\n- ")}`;
  const list = (state.feature_list = state.feature_list || { hash: null, items: [], history: [] });
  list.history.push({ at: new Date().toISOString(), decision, answer });
  if (decision === "approve") {
    list.hash = hash(text);
    list.items = r.items.map(({ slug, goal, deps }) => ({ slug, goal, deps }));
    const next = nextItem(state, list.items);
    return `[ai-dev] 機能台帳を「承認」として記録しました（${list.items.length}件）。${next ? `次に作る機能: ${next.slug}` : "今すぐ作り始められる機能はありません。"}`;
  }
  if (decision === "reject" || decision === "revise") {
    list.hash = null;
    return `[ai-dev] 機能台帳は「${decision === "reject" ? "差し戻し" : "修正"}」です。何を直すかを人に聞いて直し、もう一度承認を求めてください。`;
  }
  if (decision === "pause") return "[ai-dev] 機能台帳を「一時中断」として記録しました。承認の状態は変えていません。";
  return `[ai-dev] 機能台帳への答え「${answer}」は承認の選択肢ではないため、承認の状態は変えていません。`;
}

module.exports = { REL, APPROVE_NUM, APPROVE_PHASE, isMark, read, check, findId, nextItem, isApproved, newBlocker, record };
