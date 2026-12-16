#!/usr/bin/env node
// レビューの機械チェック。
//
//   node review.js check    テスト・lint・カバレッジ・AC とテストの対応・TDD の記録・指摘を確かめ、
//                           specs/<機能ID>/review-checks.md を作る（問題があれば終了コード 1）
//                           （受け入れの確認結果の記録は state.js verify）
//
// 結果は state.json に記録され、レビューの承認の質問は「今のコードで問題なし」のときだけ出せる。
const fs = require("fs");
const c = require("./lib/common");
const review = require("./lib/review");

// エラーを表示して、終了コード 1 で終わる。
function fail(msg) {
  console.error(`[ai-dev] ${msg}`);
  process.exit(1);
}

const [cmd] = process.argv.slice(2);
const root = c.findProjectRoot(process.cwd());
if (!root || !fs.existsSync(c.paths(root).config)) fail("このプロジェクトはまだ準備していません（.ai-dev/config.json がありません）。");
if (cmd === "verify") fail("review.js verify は state.js verify に移りました: node state.js verify <ID> pass|fail [--reason 理由]");
if (cmd !== "check") fail("使い方: review.js check");

const state = c.loadState(root);
const f = state.current && state.features[state.current];
if (!f) fail("作業中の機能がありません。");
if (f.phase !== "review" || f.status !== "in_progress") fail(`${state.current} の今の工程は ${c.PHASE_LABELS[f.phase]}（${c.statusLabel(f.status)}）です。レビューの工程で使ってください。`);

const r = review.runChecks(root, state.current, f, c.loadConfig(root) || {});
const dest = review.recordChecks(root, state.current, f, r);
c.saveState(root, state);
console.log(`[ai-dev] 機械チェック: 問題 ${r.errors.length}件 / 警告 ${r.warnings.length}件。${c.relFromRoot(root, dest)} を作りました。`);
if (r.info.length) console.log(r.info.map((x) => `  ${x}`).join("\n"));
if (r.errors.length) console.log(`問題（直すまで承認できません）:\n- ${r.errors.join("\n- ")}`);
if (r.warnings.length) console.log(`警告（人が判断します）:\n- ${r.warnings.join("\n- ")}`);
if (r.errors.length) process.exitCode = 1;
