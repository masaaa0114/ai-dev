// 管理画面のサーバー。人が自分のターミナルで起動し（scripts/panel.js）、このPCのブラウザだけから使う。
// 承認を state.json に書ける、フック以外のただ1つの場所なので、次のように守る。
//   - 127.0.0.1 だけで待ち受ける。Host と Origin が自分のものでない要求は断る（ほかのサイトやアプリからの要求を通さない）。
//   - 起動のたびに新しい鍵を作り、ファイルには書かない。ブラウザは、1回だけ使えるリンクで鍵を受け取り、要求のたびに付ける。
//     Cookie は使わない（同じPCの別のポートで動く、作っている途中のアプリにも送られてしまうため）。
//   - AI が書いた文章は文字としてだけ出し、AI が作ったモックは、画面の鍵を読めない隔離した枠で開く。
const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const path = require("path");
const { spawn } = require("child_process");
const c = require("./common");
const asks = require("./asks");
const data = require("./panel-data");
const decide = require("./decide");
const features = require("./features");
const flow = require("./flow");
const review = require("./review");
const { checkLock, toLf } = require("./lock");

const STATIC = path.join(__dirname, "..", "..", "panel");
const FILES = { "/": ["index.html", "text/html"], "/app.js": ["app.js", "text/javascript"], "/dom.js": ["dom.js", "text/javascript"], "/app.css": ["app.css", "text/css"] };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const MOCK_CSP = "sandbox allow-scripts; default-src 'self' 'unsafe-inline' data:; connect-src 'none'; form-action 'none'";
const MIME = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".webp": "image/webp" };
const BODY_MAX = 256 * 1024;
const BEAT_MS = 10 * 1000;
const LINK_MS = 5 * 60 * 1000;
const TEST_MS = 10 * 60 * 1000;
const ANSWERS = { approve: "承認", revise: "修正", reject: "差し戻し", pause: "一時中断" };

// 画面に理由を見せて断るためのエラー。
class Refuse extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// 2つの鍵が同じか（比べる時間から中身が分からないように）。
function same(a, b) {
  const x = Buffer.from(String(a || ""));
  const y = Buffer.from(String(b || ""));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// state.json を、鍵を取って読み、fn で変えて書く。fn が例外を出したら、何も書かない。
function update(root, fn) {
  const release = c.lockState(root);
  try {
    const state = c.loadState(root);
    const out = fn(state);
    c.saveState(root, state);
    return out;
  } finally {
    release();
  }
}

// 人が画面でしたことを、操作ログに残す。
function addEvent(state, text, more = {}) {
  state.events = [...(state.events || []), { at: new Date().toISOString(), who: "人", text, ...more }].slice(-200);
}

// 1〜max 文字の文章にする。長すぎるものは断る。
function textOf(v, max, label) {
  const s = typeof v === "string" ? v.trim() : "";
  if (s.length > max) throw new Refuse(400, `${label}は ${max}文字までで書いてください。`);
  return s;
}

// 人の答えを記録する。確かめる条件と残す形は、ターミナルの質問に答えたとき（hooks/post-tool.js）と同じ。
function answer(root, b) {
  const comment = textOf(b.comment, 2000, "コメント");
  return update(root, (state) => {
    const key = String(b.key || "");
    // 機能台帳は、人が画面で直すこともあるので、AI のお願いがなくても承認できる。
    const a = asks.open(state).find((x) => x.key === key) || (key === asks.LIST_KEY && !b.n ? { kind: "features", n: null } : null);
    if (!a || (a.n && a.n !== b.n)) throw new Refuse(409, "このお願いは、もう終わっているか、新しくなっています。画面を見直してください。");
    const num = key.slice(0, 3);
    let message;
    if (a.kind === "retry") {
      if (!["continue", "pause"].includes(b.answer)) throw new Refuse(400, "答えが正しくありません。");
      message = decide.applyRetry(state, num, b.answer === "continue" ? "続ける" : "一時中断", `[retry:${num}] ${a.target}`);
    } else if (a.kind === "step") {
      if (!["done", "revise"].includes(b.answer)) throw new Refuse(400, "答えが正しくありません。");
      if (b.answer === "revise" && !comment) throw new Refuse(400, "何が足りないかを書いてください。");
      message = decide.applyStep(state, num, a.target, b.answer === "done" ? "済み" : "修正");
    } else if (a.kind === "rewind") {
      message = goBack(root, state, key, b.to);
    } else {
      message = answerApproval(root, state, key, a, b, comment);
    }
    const f = state.features[key];
    if (comment) {
      const last = a.kind === "features" ? state.feature_list.history.at(-1) : f.history.at(-1);
      if (last) last.comment = comment;
      message += `\n人のコメント: ${comment}`;
    }
    if (a.n) asks.answered(state, key, a, message);
    return { ok: true };
  });
}

// 承認・修正・差し戻し・一時中断の答えを記録し、AI への伝言を返す。
function answerApproval(root, state, key, a, b, comment) {
  const label = ANSWERS[b.answer];
  if (!label) throw new Refuse(400, "答えが正しくありません。");
  if (["revise", "reject"].includes(b.answer) && !comment) throw new Refuse(400, "何を直してほしいかを書いてください。");
  const list = key === asks.LIST_KEY;
  if (b.answer === "approve") {
    // 人が読んだあとに中身が変わっていたら、読んでいないものを承認することになるので、止める。
    if (b.digest !== asks.digest(root, key, a.kind)) throw new Refuse(409, "読んだあとに中身が変わりました。もう一度見てから答えてください。");
    const why = asks.blocker(root, state, key, a.kind, a.target);
    if (why) throw new Refuse(409, why);
    if (!list && asks.highRisk(root, state, key, a.kind)) {
      const seen = Array.isArray(b.confirmed) ? b.confirmed : [];
      if (Object.keys(asks.POINTS).some((k) => !seen.includes(k))) throw new Refuse(400, "高リスクなので、4つとも確かめてください。");
    }
  }
  if (list) return features.record(root, state, decide.classify(label), label);
  const f = state.features[key];
  const count = f.history.length;
  const needsTarget = b.answer === "reject" && ["review", "acceptance"].includes(a.kind);
  if (needsTarget && !data.rewindTargets(f).some((t) => t.v === b.to)) throw new Refuse(400, "戻り先を選んでください。");
  let message = decide.apply(root, state, key.slice(0, 3), a.kind, label);
  // 「承認」を記録できない状態だったときは、履歴が増えない。理由を人に見せて、お願いは残す。
  if (f.history.length === count) throw new Refuse(409, message.replace(/^\[ai-dev\]\s*/, ""));
  if (needsTarget) {
    f.history.at(-1).comment = comment;
    message += "\n" + goBack(root, state, key, b.to);
  }
  return message;
}

// 差し戻しの戻り先を記録する。
function goBack(root, state, key, to) {
  const f = state.features[key];
  if (!data.rewindTargets(f).some((t) => t.v === to)) throw new Refuse(400, "戻り先を選んでください。");
  return decide.applyRewind(root, state, key.slice(0, 3), to);
}

// 受け入れで、人が確かめた項目の結果を記録する。
function verify(root, b) {
  return update(root, (state) => {
    const a = asks.open(state).find((x) => x.key === b.key && x.kind === "acceptance");
    if (!a) throw new Refuse(409, "この機能は、受け入れの確認を待っていません。");
    const f = state.features[b.key];
    const kept = asks.digest(root, b.key, a.kind) === a.digest;
    try {
      review.recordVerify(root, b.key, f, String(b.item || ""), b.result, textOf(b.reason, 500, "理由"));
    } catch (err) {
      throw err instanceof Refuse ? err : new Refuse(400, err.message.replace(/: --reason.*/, "。何が違うかを書いてください。"));
    }
    // 結果を書いたことで acceptance.md が変わるので、読んだ中身の印も合わせる。
    if (kept) state.asks[b.key].digest = asks.digest(root, b.key, a.kind);
    return { ok: true };
  });
}

// フローに足したステップを保存する。
function saveFlow(root, b) {
  return update(root, (state) => {
    const f = state.features[b.id];
    if (!f) throw new Refuse(404, "その機能はありません。");
    if (JSON.stringify(flow.extras(f)) !== JSON.stringify(b.base || [])) throw new Refuse(409, "ほかの画面でフローが変わりました。開き直してください。");
    let list;
    try {
      list = flow.validate(b.flow, f);
    } catch (err) {
      throw new Refuse(400, err.message);
    }
    f.flow = list;
    addEvent(state, `フローを変えた（足したステップ ${list.length}個）`, { feature: b.id });
    if (b.forNew) {
      state.flow_default = list;
      addEvent(state, "これから作る機能の、フローの標準を変えた");
    }
    return { ok: true };
  });
}

// 機能台帳（docs/features.md）の一覧を書きかえる。変えると未承認に戻る（承認した中身と合わなくなるため）。
function saveLedger(root, b) {
  return update(root, (state) => {
    const text = features.read(root);
    if (!text) throw new Refuse(404, "機能台帳がありません。");
    if (b.digest !== asks.digest(root, asks.LIST_KEY, "features")) throw new Refuse(409, "ほかの所で台帳が変わりました。もう一度やり直してください。");
    const cell = (v) => String(v || "").replace(/[\r\n|]+/g, " ").replace(/<!--|-->/g, "").trim();
    if (!Array.isArray(b.items) || b.items.length > 300) throw new Refuse(400, "一覧が正しくありません。");
    const items = b.items.map((x) => ({ slug: cell(x && x.slug), goal: cell(x && x.goal), deps: (Array.isArray(x && x.deps) ? x.deps : []).map(cell).filter(Boolean) }));
    for (const it of features.check(root, text).items) {
      if (features.findId(state, it.slug) && !items.some((x) => x.slug === it.slug)) throw new Refuse(400, `${it.slug} は、もう作り始めているので消せません。`);
    }
    const rows = items.map((x) => `| ${x.slug} | ${x.goal} | ${x.deps.join("、") || "なし"} |`);
    const table = ["| 名前 | できるようになること | 依存 |", "| --- | --- | --- |", ...rows].join("\n");
    const after = text.replace(/(<!-- EDIT:features -->\n)[\s\S]*?(<!-- \/EDIT:features -->)/, (m, a, z) => `${a}${table}\n${z}`);
    const { errors } = features.check(root, after);
    if (errors.length) throw new Refuse(400, errors.join("\n"));
    c.writeAtomic(path.join(root, features.REL), after);
    addEvent(state, `機能台帳を変えた（${items.length}件）`);
    return { ok: true };
  });
}

// 機能台帳のひな形を置く（state.js features start と同じ）。
function startLedger(root) {
  const dest = path.join(root, features.REL);
  if (fs.existsSync(dest)) throw new Refuse(409, `${features.REL} は、もうあります。`);
  const tpl = path.join(c.paths(root).templates, "features.md");
  if (!fs.existsSync(tpl)) throw new Refuse(409, "台帳のひな形がありません。setup.js sync-templates で届けてください。");
  const text = toLf(fs.readFileSync(tpl, "utf8"));
  if (!checkLock(text, text).ok) throw new Refuse(409, "台帳のひな形が正しくありません。");
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, text);
  return { ok: true };
}

const COMMANDS = ["test_command", "test_file_command", "lint_command", "coverage_command", "question_context"];
const SET_LABELS = { test_command: "テストのコマンド", test_file_command: "1ファイルだけのテスト", lint_command: "書き方の確認", coverage_command: "カバレッジのコマンド", question_context: "質問集の場所", coverage_min: "カバレッジの基準", max_parallel: "同時に進めるタスクの数", high_paths: "高リスクにする場所", allowed_mcp: "使ってよい外部の道具", real_db: "本物のDB", secret_files: "秘密のファイル", phase_profiles: "工程ごとの型" };

// 設定（.ai-dev/config.json）を変える。画面にない項目は、そのまま残す。
function saveSettings(root, b) {
  const set = b.set && typeof b.set === "object" ? b.set : {};
  const file = c.paths(root).config;
  const cfg = c.loadConfig(root);
  if (JSON.stringify(data.settings(root)) !== JSON.stringify(b.base)) throw new Refuse(409, "ほかの所で設定が変わりました。開き直してください。");
  const names = (v, label) => {
    if (!Array.isArray(v) || v.length > 100) throw new Refuse(400, `${label}が正しくありません。`);
    return [...new Set(v.map((x) => textOf(x, 200, label)).filter(Boolean))];
  };
  const whole = (v, min, max, label) => {
    if (!Number.isInteger(v) || v < min || v > max) throw new Refuse(400, `${label}は ${min}〜${max} の数にしてください。`);
    return v;
  };
  for (const [k, v] of Object.entries(set)) {
    const label = SET_LABELS[k];
    if (!label) throw new Refuse(400, "知らない設定です。");
    if (COMMANDS.includes(k)) {
      const s = textOf(v, 500, label);
      if (/[\r\n]/.test(s)) throw new Refuse(400, `${label}は1行で書いてください。`);
      if (k === "test_command" && !s) throw new Refuse(400, "テストのコマンドは空にできません。");
      // 前のコマンドに合わせた「兼ねる」の設定は、コマンドが変わったら使えない。
      if (["test_command", "coverage_command"].includes(k) && cfg[k] !== s) cfg.coverage_runs_tests = false;
      cfg[k] = s;
    } else if (k === "coverage_min") cfg[k] = whole(v, 0, 100, label);
    else if (k === "max_parallel") cfg[k] = whole(v, 1, 10, label);
    else if (k === "high_paths") cfg.risk = { ...(cfg.risk || {}), high_paths: names(v, label) };
    else if (k === "phase_profiles") {
      const now = data.settings(root);
      for (const [p, name] of Object.entries(v || {})) {
        if (!now.phase_profiles.some((x) => x.phase === p) || !now.profiles.some((x) => x.key === name)) throw new Refuse(400, "工程か型の名前が正しくありません。");
      }
      cfg.phase_profiles = { ...(cfg.phase_profiles || {}), ...v };
    } else cfg.fences = { ...(cfg.fences || {}), [k]: names(v, label) };
  }
  c.writeAtomic(file, JSON.stringify(cfg, null, 2) + "\n");
  update(root, (state) => addEvent(state, `設定を変えた：${Object.keys(set).map((k) => SET_LABELS[k]).join("・")}`));
  return { ok: true };
}

// 要求の本文（JSON）を読む。
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const parts = [];
    req.on("data", (d) => {
      size += d.length;
      if (size > BODY_MAX) {
        reject(new Refuse(413, "送る中身が大きすぎます。"));
        req.destroy();
      } else parts.push(d);
    });
    req.on("end", () => {
      try {
        const v = JSON.parse(Buffer.concat(parts).toString("utf8") || "{}");
        if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("形が違う");
        resolve(v);
      } catch {
        reject(new Refuse(400, "送った中身を読めませんでした。"));
      }
    });
    req.on("error", reject);
  });
}

// サーバーを作る。listen して、{ port, link, close } を返す。
async function start(root, { port = 4870, tries = 20 } = {}) {
  root = c.realPath(root);
  const key = crypto.randomBytes(32).toString("hex");
  const links = new Map(); // 1回だけ使えるリンクの鍵 → 期限
  const mocks = new Map(); // モックを開く切符 → 機能の ID
  const hub = new Map(); // 機能の ID → GitHub の状態（確かめた結果を少しの間使い回す）
  const test = { running: false, startedAt: null, result: null, child: null };
  let own = "";

  const gets = {
    "/api/state": () => data.overview(root),
    "/api/ask": (q) => data.askDetail(root, q.get("key")) || { gone: true },
    "/api/feature": (q) => data.featureDetail(root, known(q.get("id"))),
    "/api/doc": (q) => {
      const name = q.get("name") || "";
      if (!/^[\w-]+\.md$/.test(name)) throw new Refuse(400, "その文書は開けません。");
      const text = data.readDoc(root, known(q.get("id")), name);
      if (text === null) throw new Refuse(404, "その文書は、今のブランチにありません。");
      return { name, text };
    },
    "/api/github": async (q) => {
      const id = known(q.get("id"));
      const fresh = q.get("fresh") === "1";
      const old = hub.get(id);
      if (!fresh && old && Date.now() - Date.parse(old.at) < 60 * 1000) return old;
      const r = await data.github(root, id, fresh);
      hub.set(id, r);
      return r;
    },
    "/api/test": () => ({ running: test.running, startedAt: test.startedAt, result: test.result }),
  };
  const posts = {
    "/api/answer": (b) => answer(root, b),
    "/api/verify": (b) => verify(root, b),
    "/api/flow": (b) => saveFlow(root, b),
    "/api/ledger": (b) => saveLedger(root, b),
    "/api/ledger/start": () => startLedger(root),
    "/api/settings": (b) => saveSettings(root, b),
    "/api/test": () => runTest(),
    "/api/mock": (b) => {
      const id = known(b.id);
      const ticket = crypto.randomBytes(16).toString("hex");
      mocks.set(ticket, id);
      return { url: `/mock/${ticket}/mock.html` };
    },
  };

  // state.json にある機能の ID だけを受け付ける（パスに使うため）。
  function known(id) {
    if (!id || !Object.hasOwn(c.loadState(root).features, id) || !/^\d{3}-[a-z0-9-]+$/.test(id)) throw new Refuse(404, "その機能はありません。");
    return id;
  }

  // 人が画面から、テスト全体を動かす。
  function runTest() {
    if (test.running) throw new Refuse(409, "いまテストを動かしています。");
    const cmd = (c.loadConfig(root) || {}).test_command;
    if (!cmd) throw new Refuse(409, "テストのコマンドが決まっていません。設定で入れてください。");
    const began = Date.now();
    Object.assign(test, { running: true, startedAt: new Date(began).toISOString(), result: null });
    let out = "";
    const child = (test.child = spawn(cmd, { cwd: root, shell: true, windowsHide: true, detached: process.platform !== "win32" }));
    const timer = setTimeout(() => killTree(child), TEST_MS);
    const take = (d) => (out = (out + d).slice(-1024 * 1024));
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    const finish = (code, error) => {
      if (!test.running) return;
      clearTimeout(timer);
      const r = { at: new Date().toISOString(), ok: code === 0, tests: review.parseTestCount(out), sec: Math.round((Date.now() - began) / 1000) };
      Object.assign(test, { running: false, child: null, result: { ...r, tail: error || out.trimEnd().split(/\r?\n/).slice(-40).join("\n") } });
      try {
        update(root, (state) => {
          state.test_runs = [...(state.test_runs || []), r].slice(-30);
          addEvent(state, `テストを動かした：${r.ok ? "合格" : "不合格"}`, { kind: "check" });
        });
      } catch {
        // 記録できなくても、結果は画面に出す
      }
    };
    child.on("error", (err) => finish(1, `テストのコマンドを動かせませんでした: ${err.message}`));
    child.on("close", (code) => finish(code));
    return { ok: true };
  }

  // AI が作ったモックを、切符を持つ人にだけ、隔離した枠で見せる。
  function serveMock(url, res) {
    const [, , ticket, ...rest] = url.pathname.split("/");
    const id = mocks.get(ticket);
    if (!id) throw new Refuse(404, "モックを開けません。");
    const dir = c.realPath(path.join(root, "specs", id, c.featureFile(root, id, "ui")));
    const file = c.realPath(path.join(dir, ...rest.map(decodeURIComponent)));
    const type = MIME[path.extname(file).toLowerCase()];
    if (!c.norm(file).startsWith(c.norm(dir) + "/") || !type || !fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Refuse(404, "モックを開けません。");
    send(res, 200, fs.readFileSync(file), type, { "Content-Security-Policy": MOCK_CSP, "Cross-Origin-Resource-Policy": "cross-origin" });
  }

  function send(res, status, body, type = "application/json", more = {}) {
    res.writeHead(status, {
      "Content-Type": `${type}; charset=utf-8`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Content-Security-Policy": CSP,
      ...more,
    });
    res.end(body);
  }

  async function handle(req, res) {
    // 別の名前でこのPCを指す要求（DNS リバインディング）を断る。
    if (req.headers.host !== own) throw new Refuse(403, "この場所からは使えません。");
    const url = new URL(req.url, `http://${own}`);
    const get = req.method === "GET";
    if (get && FILES[url.pathname]) {
      const [file, type] = FILES[url.pathname];
      return send(res, 200, fs.readFileSync(path.join(STATIC, file)), type);
    }
    if (get && url.pathname.startsWith("/mock/")) return serveMock(url, res);
    if (!get && req.method !== "POST") throw new Refuse(405, "使えない操作です。");
    if (!get && req.headers.origin !== `http://${own}`) throw new Refuse(403, "ほかのサイトからは使えません。");
    if (!get && !/^application\/json\b/.test(req.headers["content-type"] || "")) throw new Refuse(415, "JSON で送ってください。");
    if (!get && url.pathname === "/api/login") {
      const { once } = await readBody(req);
      const until = typeof once === "string" && links.get(once);
      links.delete(once);
      if (!until || until < Date.now()) throw new Refuse(401, "このリンクは、もう使えません。ターミナルで Enter を押して、開き直してください。");
      return send(res, 200, JSON.stringify({ key }));
    }
    if (!same(req.headers["x-ai-dev-key"], key)) throw new Refuse(401, "画面の鍵がありません。ターミナルで Enter を押して、開き直してください。");
    const table = get ? gets : posts;
    if (!Object.hasOwn(table, url.pathname)) throw new Refuse(404, "ありません。");
    const body = JSON.stringify(await table[url.pathname](get ? url.searchParams : await readBody(req)));
    // 前に渡したものと同じなら、中身を送らない。
    const tag = crypto.createHash("sha256").update(body).digest("hex").slice(0, 24);
    if (get && url.searchParams.get("have") === tag) return send(res, 200, JSON.stringify({ same: true }));
    send(res, 200, get ? `{"tag":"${tag}","data":${body}}` : body);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (!(err instanceof Refuse)) console.error(`[ai-dev] 画面のエラー: ${err && err.stack ? err.stack : err}`);
      if (!res.headersSent) send(res, err.status || 500, JSON.stringify({ error: err instanceof Refuse ? err.message : `うまくいきませんでした: ${err.message}` }));
      else res.end();
    });
  });
  // 決めた番号が使われていたら、次の番号を試す。
  for (let p = port; ; p++) {
    const err = await new Promise((resolve) => {
      server.once("error", resolve);
      server.listen(p, "127.0.0.1", () => {
        server.removeListener("error", resolve);
        resolve(null);
      });
    });
    if (!err) break;
    if (err.code !== "EADDRINUSE" || p >= port + tries) throw err;
  }
  const real = server.address().port;
  own = `127.0.0.1:${real}`;

  const mark = asks.panelFile(root);
  const beat = () => c.writeAtomic(mark, JSON.stringify({ pid: process.pid, port: real, at: new Date().toISOString() }));
  beat();
  const timer = setInterval(() => {
    try {
      beat();
    } catch {
      // 次の回に書く
    }
  }, BEAT_MS);
  timer.unref();

  let closed = false;
  return {
    port: real,
    // 1回だけ使えるリンクを作る。鍵は # の後ろに置き、サーバーの記録や参照元に残らないようにする。
    link() {
      const once = crypto.randomBytes(24).toString("hex");
      links.set(once, Date.now() + LINK_MS);
      return `http://${own}/#once=${once}`;
    },
    close() {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      if (test.child) killTree(test.child);
      try {
        if (JSON.parse(fs.readFileSync(mark, "utf8")).pid === process.pid) fs.unlinkSync(mark);
      } catch {
        // もう消えている
      }
      server.close();
      server.closeAllConnections();
    },
  };
}

// シェルから動かしたテストを、その子のプロセスごと止める。
function killTree(child) {
  try {
    if (process.platform === "win32") spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true });
    else process.kill(-child.pid, "SIGKILL");
  } catch {
    // もう終わっている
  }
}

module.exports = { start };
