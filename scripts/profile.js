#!/usr/bin/env node
// 工程で使う型（探索型・安定型）とモデルを表示する。
//
//   node profile.js show <工程>   型・モデル・スタイルを JSON で表示する
//   node profile.js list          すべての工程の割り当てを表示する
const path = require("path");
const common = require("./lib/common");
const { resolve, DEFAULT_PHASE_PROFILES } = require("./lib/profile");

// 命令（show・list）を読み、工程の型とモデルを表示する。
function main() {
  const [cmd, phase] = process.argv.slice(2);
  try {
    const root = common.findProjectRoot(process.env.CLAUDE_PROJECT_DIR || process.cwd());
    const config = root ? common.loadConfig(root) : null;
    if (cmd === "show") console.log(JSON.stringify(resolve(config, phase), null, 2));
    else if (cmd === "list") {
      for (const ph of Object.keys(DEFAULT_PHASE_PROFILES)) {
        const r = resolve(config, ph);
        console.log(`${ph}\t${r.label}\t${r.model}`);
      }
    } else throw new Error("使い方: profile.js show <工程> | list");
  } catch (err) {
    console.error(`[ai-dev] ${err.message}`);
    process.exit(1);
  }
}

if (require.main === module) main();
