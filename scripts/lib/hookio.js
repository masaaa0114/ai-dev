// フックの入出力。標準入力の JSON を読み、判断を JSON で返す。
const fs = require("fs");
const path = require("path");

// 標準入力から、フックの入力の JSON を読む。読めなければ空のオブジェクト。
function readInput() {
  return new Promise((resolve) => {
    let raw = "";
    process.stdin.on("data", (c) => (raw += c));
    process.stdin.on("end", () => {
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve({});
      }
    });
  });
}

// 結果の JSON を標準出力に書いて終わる。
function emit(obj) {
  process.stdout.write(JSON.stringify(obj));
  process.exit(0);
}

// 止めたときに、その理由を受け取る関数（操作ログに残すため。pre-tool.js が決める）。
let onDeny = null;
function setOnDeny(fn) {
  onDeny = fn;
}

// PreToolUse で、理由をつけてツールの使用を止める。
function deny(reason) {
  try {
    if (onDeny) onDeny(reason);
  } catch {
    // 記録できなくても、止めることは必ず行う
  }
  emit({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: `[ai-dev] ${reason}`,
    },
  });
}

// PreToolUse で、理由を見せて、人に許可を求める。
function askHuman(reason) {
  emit({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "ask",
      permissionDecisionReason: `[ai-dev] ${reason}`,
    },
  });
}

// Claude に伝える文章（additionalContext）を出力して終わる。
function addContext(eventName, text) {
  emit({ hookSpecificOutput: { hookEventName: eventName, additionalContext: text } });
}

// フック自身の不具合で作業を止めないように、エラーは記録して通す（fail-open）。
function logError(root, err) {
  try {
    if (!root) return;
    const file = path.join(root, ".ai-dev", "hook-errors.log");
    fs.appendFileSync(file, `${new Date().toISOString()} ${err && err.stack ? err.stack : err}\n`);
  } catch {
    // 記録にも失敗したら何もしない
  }
}

module.exports = { readInput, emit, deny, setOnDeny, askHuman, addContext, logError };
