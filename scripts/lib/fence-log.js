// 柵が止めた操作の記録（管理画面の操作ログで見せる）。git で管理しない所に置く。
// コマンドの中身は残さない（秘密の値が入っていることがあるため）。残すのは、道具の名前と、止めた理由の1行目だけ。
const fs = require("fs");
const asks = require("./asks");

const MAX_BYTES = 256 * 1024;
const NAME = "ai-dev-fences.jsonl";

// 止めた操作を1行足す。大きくなりすぎたら、新しいほうの半分だけを残す。
function add(root, input, reason) {
  const file = asks.localFile(root, NAME);
  const line = { at: new Date().toISOString(), tool: input.tool_name, agent: input.agent_type || "", reason: String(reason).split("\n")[0].slice(0, 200) };
  fs.appendFileSync(file, JSON.stringify(line) + "\n");
  if (fs.statSync(file).size > MAX_BYTES) {
    const lines = fs.readFileSync(file, "utf8").trimEnd().split("\n");
    fs.writeFileSync(file, lines.slice(Math.floor(lines.length / 2)).join("\n") + "\n");
  }
}

// 記録を、新しい順に limit 件まで読む。
function read(root, limit = 200) {
  const file = asks.localFile(root, NAME);
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").trimEnd().split("\n").slice(-limit).reverse().flatMap((l) => {
    try {
      return [JSON.parse(l)];
    } catch {
      return []; // 書きかけの行
    }
  });
}

module.exports = { add, read };
