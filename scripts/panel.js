#!/usr/bin/env node
// 管理画面を開く。人が、自分のターミナルで、プロジェクトのフォルダから起動する（AI は起動できない）。
//
//   node panel.js [--port 4870] [--no-open]
//
// 開いている間は、AI の承認のお願いが画面に届く。止めるときは Ctrl+C。Enter で、画面を開き直す。
const fs = require("fs");
const { spawn } = require("child_process");
const c = require("./lib/common");
const asks = require("./lib/asks");

// エラーを表示して、終了コード 1 で終わる。
function fail(msg) {
  console.error(`[ai-dev] ${msg}`);
  process.exit(1);
}

// 既定のブラウザでリンクを開く。開けなくても、リンクは表示してあるので、そのまま続ける。
function openBrowser(url) {
  const [cmd, args] = process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]] : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  const child = spawn(cmd, args, { stdio: "ignore", detached: true });
  child.on("error", () => {});
  child.unref();
}

async function main() {
  const args = process.argv.slice(2);
  // Claude Code のシェルから起動すると、画面の鍵が AI に見えてしまう。
  if (process.env.CLAUDECODE) fail("管理画面は、Claude Code の中からは起動できません（承認は人だけが行うため）。自分のターミナルを開いて、起動してください。");
  const pi = args.indexOf("--port");
  const port = pi >= 0 ? Number(args[pi + 1]) : 4870;
  if (!Number.isInteger(port) || port < 1024 || port > 65000) fail("--port は 1024〜65000 の数で指定してください。");
  const found = c.findProjectRoot(process.cwd());
  if (!found || !fs.existsSync(c.paths(found).config)) fail("このプロジェクトはまだ準備していません（.ai-dev/config.json がありません）。プロジェクトのフォルダで、Claude Code の /ai-dev:dev から準備してください。");
  const root = c.stateRoot(found);
  const live = asks.livePanel(root);
  if (live) fail(`このプロジェクトの管理画面は、もう開いています（http://127.0.0.1:${live.port}）。開き直すときは、そのターミナルで Enter を押してください。`);
  const panel = await require("./lib/panel-server").start(root, { port });
  const show = () => {
    const url = panel.link();
    console.log(`[ai-dev] 管理画面: ${url}\n         このリンクは1回だけ使えます。ほかの人や AI に渡さないでください。`);
    if (!args.includes("--no-open")) openBrowser(url);
  };
  show();
  console.log("[ai-dev] このターミナルは開いたままにしてください。Enter で画面を開き直し、Ctrl+C で終わります。");
  process.stdin.on("data", show);
  const stop = () => {
    panel.close();
    process.exit(0);
  };
  for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, stop);
  process.on("exit", () => panel.close());
}

main().catch((err) => fail(`管理画面を開けませんでした: ${err.message}`));
