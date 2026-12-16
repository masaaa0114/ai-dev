// 承認で凍結した上流の成果物（requirements など）に、後で気づいた差分を記録する。
// 成果物そのものは書き換えず、specs/<機能ID>/amendments.md に追記する（review・acceptance が読む）。
const fs = require("fs");
const path = require("path");

const HEADER = "<!-- ai-dev が state.js amend で追記するファイルです。編集しないでください。 -->\n# 凍結後の補足\n\n承認済みの成果物は書き換えず、後で気づいた差分をここに残します。\n\n| 日付 | 対象 | 補足 | 理由 |\n| --- | --- | --- | --- |\n";

// amendments.md の場所を返す。
function amendFile(root, featureId) {
  return path.join(root, "specs", featureId, "amendments.md");
}

// 表のセルに入れられるように、| と改行を置きかえる。
function cell(s) {
  return String(s || "").replace(/\|/g, "/").replace(/\r?\n/g, " ").trim();
}

// amendments.md に補足を1行追記する（ファイルがなければ見出しから作る）。
function add(root, featureId, { target, note, reason }) {
  const file = amendFile(root, featureId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : HEADER;
  const date = new Date().toISOString().slice(0, 10);
  const sep = text.endsWith("\n") ? "" : "\n";
  fs.writeFileSync(file, `${text}${sep}| ${date} | ${cell(target)} | ${cell(note)} | ${cell(reason)} |\n`);
  return file;
}

// amendments.md の補足の行数を数える。
function count(root, featureId) {
  const file = amendFile(root, featureId);
  if (!fs.existsSync(file)) return 0;
  return fs.readFileSync(file, "utf8").split(/\r?\n/).filter((l) => /^\| \d{4}-\d{2}-\d{2} \|/.test(l)).length;
}

module.exports = { add, count, amendFile };
