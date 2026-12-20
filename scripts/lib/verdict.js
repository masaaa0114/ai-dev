// 確認役の AI（実装計画の確認・レビュー）の判定ファイル。
// 確認役が編集ツールで書いた内容を state.json に記録し（post-tool.js）、同じ内容のときだけ信じる。
// シェルなどで書いた判定は、記録と合わないので通らない。
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const c = require("./common");
const { questionErrors } = require("./questions");

// ファイル名 → 書いてよいエージェント（改名前の名前も読む）。
const WRITERS = {
  "plan-verdict.md": /(^|:)plan-check$/,
  "design-check.md": /(^|:)plan-check$/,
  "review-verdict.md": /(^|:)review$/,
  "ai-review.md": /(^|:)review$/,
};
// 判定が何を確かめたものか。判定を書いた時点の、この成果物の中身を覚えておき、あとで変わっていたら古い判定とみなす。
// （レビューの判定は、中に書かれた「コミット: <SHA>」でコードの鮮度を確かめる。lib/review.js）
const BASIS = { "plan-verdict.md": "plan.md", "design-check.md": "plan.md" };

// ファイルの中身（改行は LF にそろえる）の SHA-256 を返す。
function hash(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n")).digest("hex");
}

// 書いたエージェントが確認役なら記録する。記録したら true。
function record(root, state, filePath, agentType) {
  const abs = path.resolve(root, filePath || "");
  const rel = path.relative(root, abs).replace(/\\/g, "/");
  const m = rel.match(/^specs\/(\d{3}-[^/]+)\/([^/]+)$/);
  const f = m && state.features[m[1]];
  const name = m && m[2].toLowerCase();
  if (!f || !WRITERS[name] || !WRITERS[name].test(agentType || "") || !fs.existsSync(abs)) return false;
  f.verdicts = { ...(f.verdicts || {}), [name]: hash(abs) };
  if (BASIS[name]) {
    const basis = path.join(root, "specs", m[1], BASIS[name]);
    f.verdict_basis = { ...(f.verdict_basis || {}), [name]: fs.existsSync(basis) ? hash(basis) : null };
  }
  return true;
}

// 判定ファイルが、確認役が書いたときの内容のままか（記録したハッシュと同じか）。
function trusted(root, id, f, name) {
  const file = path.join(root, "specs", id, name);
  return fs.existsSync(file) && !!(f.verdicts && f.verdicts[name] === hash(file));
}

// 実装計画を次へ進めてよいか（state.js advance と、高リスクの plan の承認の質問で使う）。よければ null、だめなら理由。
function planBlocker(root, id, f) {
  const name = c.featureFile(root, id, "plan-verdict.md");
  const file = path.join(root, "specs", id, name);
  const plan = path.join(root, "specs", id, "plan.md");
  if (!fs.existsSync(file)) return "別の AI の実装計画の確認がありません（ai-dev:plan-check を呼んでください）。";
  if (!trusted(root, id, f, name)) return `${name} が、実装計画を確認する AI の書いた内容ではありません（ai-dev:plan-check を呼び直してください。判定は編集ツールで書きます）。`;
  const basis = f.verdict_basis && f.verdict_basis[name];
  if (!basis || !fs.existsSync(plan) || basis !== hash(plan)) return "実装計画の確認のあとに、plan.md が変わっています（ai-dev:plan-check を呼び直してください）。";
  if (!/^判定[:：]\s*合格\s*$/m.test(fs.readFileSync(file, "utf8"))) return `実装計画の確認が合格していません（${name} の指摘を直して、ai-dev:plan-check を呼び直してください）。`;
  // 人に聞いていない質問が残っていたら、AI が推測で決めた計画のまま進めない。
  const asked = questionErrors(root, fs.readFileSync(plan, "utf8"), "plan");
  if (asked.length) return `plan.md: ${asked.join("\n- ")}`;
  return null;
}

module.exports = { record, trusted, planBlocker };
