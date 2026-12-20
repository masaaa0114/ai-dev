// 質問集（config.json の question_context が指すファイル）と、成果物の「質問の記録」の表を突き合わせ、人に聞いていない質問を見つける。
// 人が気づいていないところを AI が推測で埋めて進まないように、答えの出ていない質問が残っていれば先へ進ませない。
// 人が答えた（回答）・人がスキップした（スキップ）・この機能に関係がない（対象外）の、どれかになれば解消する。
// 記録が人の答えどおりかは機械では分からないので、進行役が表を人に見せて確かめる。
const fs = require("fs");
const path = require("path");
const c = require("./common");
const { parseTable } = require("./trace");

// 質問集の既定の置き場所と、プラグインが持っている元のファイル。
const DEFAULT_PATH = "docs/question-context.md";
const PLUGIN_FILE = path.join(__dirname, "..", "..", "docs", "templates", "question-context.md");
const KINDS = { request: "要望書", ui: "UI設計", plan: "実装計画" };
const STATES = ["回答", "スキップ", "対象外"];
// 人が「ここまででOK」を選んだことを表す行の番号。
const REST = "残り";

// 設定（config.json の question_context）が指す質問集の場所。相対パスはプロジェクトの本体から数える。設定がなければ既定の場所。
function projectPath(root) {
  const set = (c.loadConfig(root) || {}).question_context;
  return path.resolve(root, typeof set === "string" && set.trim() ? set.trim() : DEFAULT_PATH);
}

// 実際に読む質問集の場所。設定がなく、既定の場所にもないとき（前の版で準備したプロジェクト）は、プラグインのものを使う。
// 設定したファイルがないときは、書き間違いに気づけるように、ほかのものでは代えない。
function guidePath(root) {
  const own = projectPath(root);
  const set = (c.loadConfig(root) || {}).question_context;
  return fs.existsSync(own) || set ? own : PLUGIN_FILE;
}

// 質問集を読む。ファイルがない・印がない・番号の間違いがあるときは、人が直せるように理由を errors で返す。
function readGuide(root, kind) {
  const file = guidePath(root);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return { file, text: "", errors: [`質問集 ${file} がありません。人に、.ai-dev/config.json の question_context のパスを確かめてもらってください（setup.js sync-templates で、そのパスにひな形を置けます）。`] };
  const text = fs.readFileSync(file, "utf8");
  const errors = [];
  if (!new RegExp(`<!-- QUESTIONS:${kind} -->[\\s\\S]*?<!-- /QUESTIONS:${kind} -->`).test(text)) errors.push(`質問集 ${file} に、${KINDS[kind]}の質問の印（<!-- QUESTIONS:${kind} --> と <!-- /QUESTIONS:${kind} -->）がありません。`);
  const ids = new Set();
  for (const q of listQuestions(text, kind)) {
    if (!q.id) errors.push(`質問集 ${file} に、番号のない質問があります（${q.ask}）。番号を付けてください。`);
    else if (ids.has(q.id)) errors.push(`質問集 ${file} の番号 ${q.id} が重なっています。`);
    ids.add(q.id);
  }
  return { file, text, errors };
}

// 質問集から、工程（request・ui・plan）で聞くことの一覧 [{ id, ask }] を取り出す。
function listQuestions(guide, kind) {
  const m = guide.match(new RegExp(`<!-- QUESTIONS:${kind} -->([\\s\\S]*?)<!-- /QUESTIONS:${kind} -->`));
  if (!m) return [];
  return parseTable(m[1]).rows.filter((r) => r.some(Boolean)).map((r) => ({ id: r[0] || "", ask: r[1] || "" }));
}

// 成果物の「質問の記録」を読む。欄がない成果物（この仕組みより前に作ったもの）は null。
function readRecord(text) {
  const m = text.match(/<!-- EDIT:questions -->([\s\S]*?)<!-- \/EDIT:questions -->/);
  if (!m) return null;
  return parseTable(m[1])
    .rows.filter((r) => r.some(Boolean))
    .map(([id = "", ask = "", state = "", answer = ""]) => ({ id, ask, state: state.replace(/`/g, ""), answer }));
}

// 答えの出ていない質問（open）と、記録の書き方の間違い（errors）を返す。
function check(guide, text, kind) {
  const record = readRecord(text);
  if (!record) return { open: [], errors: [] };
  const errors = [];
  const rest = record.find((r) => r.id === REST);
  const restDone = !!rest && (rest.state === "スキップ" || (rest.state === "対象外" && !!rest.answer));
  if (rest && !restDone) errors.push(`質問の記録の「${REST}」は、状態を「スキップ」（人が「ここまででOK」を選んだとき）か、理由つきの「対象外」にしてください。`);
  const seen = new Map();
  const open = [];
  for (const r of record) {
    if (r.id === REST) continue;
    if (!r.id) errors.push(`質問の記録に、番号のない行があります（${r.ask || r.answer}）。`);
    else if (seen.has(r.id)) errors.push(`質問の記録の ${r.id} が重なっています。1行にまとめてください。`);
    seen.set(r.id, r);
    if (r.state === "" || r.state === "未回答") {
      if (!restDone) open.push({ id: r.id, ask: r.ask });
    } else if (!STATES.includes(r.state)) errors.push(`質問の記録の ${r.id} の状態「${r.state}」は使えません（${STATES.join("・")}・未回答）。`);
    else if (r.state === "回答" && !r.answer) errors.push(`質問の記録の ${r.id} は「回答」なのに、答えが空です。`);
    else if (r.state === "対象外" && !r.answer) errors.push(`質問の記録の ${r.id} を「対象外」にした理由が空です。`);
  }
  if (!restDone) for (const q of listQuestions(guide, kind)) if (!seen.has(q.id)) open.push(q);
  return { open, errors };
}

// 先へ進むのを止める理由の一覧。空なら進んでよい。
function questionErrors(root, text, kind) {
  if (!readRecord(text)) return [];
  const guide = readGuide(root, kind);
  if (guide.errors.length) return guide.errors;
  const r = check(guide.text, text, kind);
  const out = [...r.errors];
  if (r.open.length) {
    out.push(
      `人に聞いていない質問が ${r.open.length}件あります（${r.open.map((q) => `${q.id} ${q.ask}`).join(" / ")}）。` +
        "推測で埋めずに人に聞き、「質問の記録」に書いてください。人が「ここまででOK」を選んだら「残り」の行を「スキップ」で足します。",
    );
  }
  return out;
}

module.exports = { KINDS, DEFAULT_PATH, PLUGIN_FILE, projectPath, readGuide, listQuestions, readRecord, check, questionErrors };
