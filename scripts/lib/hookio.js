// フックの入出力。標準入力の JSON を読み、判断を JSON で返す。
const fs = require("fs");
const path = require("path");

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

function emit(obj) {
  process.stdout.write(JSON.stringify(obj));
  process.exit(0);
}

function deny(reason) {
  emit({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: `[ai-dev] ${reason}`,
    },
  });
}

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

module.exports = { readInput, emit, deny, addContext, logError };
