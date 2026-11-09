#!/usr/bin/env node
// 検査キットを、作成済みのアプリのフォルダに置く。
//
//   node audit-kit/install.js <アプリのフォルダ>
//
// 置くもの（アプリ側）:
//   .audit/bin/audit.js                 検査の進行と記録のコマンド
//   .claude/skills/audit/SKILL.md       /audit（進行役の手順）
//   .claude/agents/audit-reviewer.md    読み取り専用のレビュアー
// .audit/state.json など、検査の記録は上書きしない（キットだけを更新できる）。
const fs = require("fs");
const path = require("path");

const target = process.argv[2];
if (!target) {
  console.error("使い方: node audit-kit/install.js <アプリのフォルダ>");
  process.exit(1);
}
const dest = path.resolve(target);
if (!fs.existsSync(dest) || !fs.statSync(dest).isDirectory()) {
  console.error(`[audit-kit] フォルダがありません: ${dest}`);
  process.exit(1);
}
const payload = path.join(__dirname, "payload");
if (path.resolve(dest) === path.resolve(__dirname, "..")) {
  console.error("[audit-kit] このリポジトリ自身には置けません。検査したいアプリのフォルダを指定してください。");
  process.exit(1);
}

const copied = [];
(function copy(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const from = path.join(dir, e.name);
    if (e.isDirectory()) copy(from);
    else {
      const to = path.join(dest, path.relative(payload, from));
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
      copied.push(path.relative(dest, to).split(path.sep).join("/"));
    }
  }
})(payload);

console.log(`[audit-kit] ${dest} に置きました:\n  ${copied.join("\n  ")}`);
console.log(`\n次の手順:\n  1. cd "${dest}" && claude\n  2. /audit と入力（初回は準備から始まります）`);
