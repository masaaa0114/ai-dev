// 確認役の AI（実装計画の確認・レビュー）の判定ファイル。
// 確認役が編集ツールで書いた内容を state.json に記録し（post-tool.js）、同じ内容のときだけ信じる。
// シェルなどで書いた判定は、記録と合わないので通らない。
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

// ファイル名 → 書いてよいエージェント。
const WRITERS = {
  "plan-verdict.md": /(^|:)plan-check$/,
  "review-verdict.md": /(^|:)review$/,
};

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
  return true;
}

function trusted(root, id, f, name) {
  const file = path.join(root, "specs", id, name);
  return fs.existsSync(file) && !!(f.verdicts && f.verdicts[name] === hash(file));
}

module.exports = { record, trusted };
