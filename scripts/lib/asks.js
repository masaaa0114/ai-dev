// 管理画面への「承認のお願い」。AI は state.js ask で頼んで待ち、人が画面で答える。
// お願いは state.json の asks、答えたあとの伝言は ask_results に置く。AI が書けるのはお願いだけで、答えは画面（lib/panel-server.js）だけが書く。
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const c = require("./common");
const features = require("./features");
const gate = require("./gate");
const risk = require("./risk");

const LIST_KEY = "features"; // 機能台帳のお願いの名前（ほかは機能の ID）
const ALIVE_MS = 45 * 1000;
const POINTS = { intent: "変更の意図と考え方", impact: "影響の範囲と、元に戻せない操作", tests: "壊れてはいけない動きのテスト", findings: "指摘への対応" };

// git で管理しない、このPCだけのファイルの場所（state.json の鍵と同じく .git の中。なければ .ai-dev の中）。
function localFile(root, name) {
  const home = c.stateRoot(root);
  const git = path.join(home, ".git");
  return path.join(fs.existsSync(git) && fs.statSync(git).isDirectory() ? git : path.join(home, ".ai-dev"), name);
}

// 画面が開いている印のファイル。
function panelFile(root) {
  return localFile(root, "ai-dev-panel.json");
}

// 人が管理画面を開いていれば { pid, port, at }。閉じていれば null。
function livePanel(root) {
  try {
    const p = JSON.parse(fs.readFileSync(panelFile(root), "utf8"));
    if (Date.now() - Date.parse(p.at) > ALIVE_MS) return null;
    process.kill(p.pid, 0);
    return p;
  } catch (err) {
    // ほかの利用者のプロセスでも、動いてはいる。
    return err.code === "EPERM" ? JSON.parse(fs.readFileSync(panelFile(root), "utf8")) : null;
  }
}

// お願いの対象になる成果物のファイル（specs/<機能ID>/ の中の名前）。人に見せるものと、中身が変わっていないかを確かめるもの。
function docsOf(root, id, kind) {
  const names = {
    request: ["request.md"],
    requirements: ["requirements.md"],
    spec: ["requirements.md", "spec.md"],
    plan: ["plan.md", c.featureFile(root, id, "plan-verdict.md")],
    tasks: ["tasks.md"],
    review: ["review.md", "review-checks.md", c.featureFile(root, id, "review-verdict.md")],
    acceptance: ["acceptance.md"],
    ui: [c.featureFile(root, id, "ui.md"), `${c.featureFile(root, id, "ui")}/mock.html`],
  }[kind];
  return (names || []).filter((n) => fs.existsSync(path.join(root, "specs", id, n)));
}

// 今の成果物の中身を表す印。人が見たものと、答えるときのものが同じかを比べる。
function digest(root, key, kind) {
  const h = crypto.createHash("sha256");
  if (key === LIST_KEY) h.update(features.read(root) || "");
  else for (const n of docsOf(root, key, kind)) h.update(n + "\0").update(fs.readFileSync(path.join(root, "specs", key, n)));
  return h.digest("hex").slice(0, 32);
}

// 承認を求めてよいか（だめなら理由）。
function blocker(root, state, key, kind, target) {
  if (key === LIST_KEY) return gate.featureListBlocker(root);
  if (!state.features[key]) return `${key} は state.json にありません。`;
  if (kind === "rewind") return gate.rewindBlocker(state, key);
  if (kind === "retry") return gate.retryBlocker(state, key, target);
  if (kind === "step") return gate.stepBlocker(state, key, target);
  return gate.approvalBlocker(root, state, key, kind);
}

// 高リスクか。計画とレビューのときだけ、人に4点を確かめてもらう。
function highRisk(root, state, key, kind) {
  return ["plan", "review"].includes(kind) && risk.assess(root, key, state.features[key], kind).level === "high";
}

// お願いを state に登録する。同じお願いがもうあれば、それを使う。
function request(root, state, { key, kind, target = null, note = "", points = {} }) {
  const why = blocker(root, state, key, kind, target);
  if (why) throw new Error(why);
  if (highRisk(root, state, key, kind)) {
    const miss = Object.keys(POINTS).filter((k) => !points[k]);
    if (miss.length) throw new Error(`高リスクなので、人に見せる4点が要ります。足りないもの: ${miss.map((k) => `--${k}（${POINTS[k]}）`).join("・")}`);
  }
  state.asks = state.asks || {};
  const old = state.asks[key];
  const next = { kind, target, note, points, digest: digest(root, key, kind) };
  if (old && Object.keys(next).every((k) => JSON.stringify(old[k]) === JSON.stringify(next[k]))) return old;
  return (state.asks[key] = { n: crypto.randomBytes(8).toString("hex"), at: new Date().toISOString(), ...next });
}

// 人が答えたことを、待っている AI に伝えるために残す。
function answered(state, key, ask, message) {
  if (state.asks) delete state.asks[key];
  const keep = (state.ask_results || []).slice(-19);
  state.ask_results = [...keep, { n: ask.n, key, kind: ask.kind, target: ask.target, at: new Date().toISOString(), message, read: false }];
}

// まだ AI が読んでいない答え。読んだことにして返す。
function takeResult(state, match) {
  const r = (state.ask_results || []).find((x) => !x.read && match(x));
  if (r) r.read = true;
  return r || null;
}

// 今も答えを求めているお願いの一覧（工程が先へ進んで、意味がなくなったものは除く）。
function open(state) {
  return Object.entries(state.asks || {})
    .filter(([key, a]) => {
      if (key === LIST_KEY) return true;
      const f = state.features[key];
      if (!f) return false;
      if (a.kind === "rewind") return !!f.rewind_pending;
      if (a.kind === "retry") return gate.retryBlocker(state, key, a.target) === null;
      if (a.kind === "step") return gate.stepBlocker(state, key, a.target) === null;
      if (a.kind === "ui") return !!f.ui && f.ui.status === "in_progress";
      return f.phase === a.kind && f.status === "in_progress" && !f.rewind_pending;
    })
    .map(([key, a]) => ({ key, ...a }))
    .sort((a, b) => (a.at < b.at ? -1 : 1));
}

module.exports = { LIST_KEY, POINTS, localFile, panelFile, livePanel, docsOf, digest, blocker, highRisk, request, answered, takeResult, open };
