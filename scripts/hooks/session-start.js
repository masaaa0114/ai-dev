// SessionStart: ai-dev を使っているプロジェクトなら、scripts の場所と今の状態を Claude に伝える。
const path = require("path");
const c = require("../lib/common");
const asks = require("../lib/asks");
const { readInput, addContext, logError } = require("../lib/hookio");

// フックの入口。ai-dev のプロジェクトなら、scripts の場所と作業中の機能を Claude に伝える。
async function main() {
  const input = await readInput();
  const root = c.findProjectRoot(input.cwd);
  if (!root) return;
  try {
    const scripts = path.resolve(__dirname, "..").replace(/\\/g, "/");
    const state = c.loadState(root);
    const lines = [`[ai-dev] このプロジェクトは ai-dev を使っています。scripts: ${scripts}`];
    const f = state.current && state.features[state.current];
    if (f) {
      lines.push(`[ai-dev] 作業中の機能: ${state.current}（${c.PHASE_LABELS[f.phase]}・${c.statusLabel(f.status)}）。再開するには /ai-dev:dev を使います。`);
    }
    if (asks.livePanel(root)) lines.push("[ai-dev] 人が管理画面を開いています。承認は AskUserQuestion ではなく、state.js ask <工程> でお願いしてください（/ai-dev:dev の §1.3）。");
    addContext("SessionStart", lines.join("\n"));
  } catch (err) {
    logError(root, err);
  }
}

main();
