// 管理画面（scripts/panel.js・lib/panel-server.js）と、そこへのお願い（state.js ask・step）のテスト。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const http = require("http");
const path = require("path");
const { spawn, spawnSync } = require("child_process");
const h = require("./helpers");
const L = require("./light-project");
const panel = require("../scripts/lib/panel-server");
const data = require("../scripts/lib/panel-data");
const flow = require("../scripts/lib/flow");
const asks = require("../scripts/lib/asks");
const review = require("../scripts/lib/review");

const ID = L.ID;
let nextPort = 21000 + (process.pid % 20000);

// 画面のサーバーを動かし、鍵を受け取って、要求を送る関数を返す。
async function open(t, root) {
  const p = await panel.start(root, { port: (nextPort += 30) });
  t.after(() => p.close());
  const call = (url, { body, headers = {}, method } = {}) =>
    new Promise((resolve, reject) => {
      const own = `127.0.0.1:${p.port}`;
      const req = http.request({ host: "127.0.0.1", port: p.port, path: url, method: method || (body === undefined ? "GET" : "POST"), headers: { Host: own, ...(body === undefined ? {} : { Origin: `http://${own}`, "Content-Type": "application/json" }), ...headers } }, (res) => {
        let text = "";
        res.on("data", (d) => (text += d));
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text, json: /json/.test(res.headers["content-type"]) ? JSON.parse(text) : null }));
      });
      req.on("error", reject);
      req.end(body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body));
    });
  const once = p.link().split("once=")[1];
  const key = (await call("/api/login", { body: { once } })).json.key;
  const api = (url, body, headers) => call(url, { body, headers: { "X-Ai-Dev-Key": key, ...headers } });
  return { p, call, api, once, key };
}

// 要望書の承認をお願いできるところ。
function waiting() {
  const root = L.lightProject();
  h.fillRequest(root, "001");
  return root;
}
const ask = (root, ...args) => h.node(root, "state.js", ["ask", ...args, "--wait", "0"]);
// 画面で見た中身に対して答える。
async function reply(api, key, more) {
  const d = (await api(`/api/ask?key=${key}`)).json.data;
  return api("/api/answer", { key, n: d.n, digest: d.digest, ...more });
}

test("鍵のない要求・別のサイトからの要求・別の名前での要求を断る", async (t) => {
  const root = waiting();
  const { call, api, once, key, p } = await open(t, root);
  assert.equal((await call("/api/state")).status, 401);
  assert.equal((await call("/api/state", { headers: { "X-Ai-Dev-Key": "0".repeat(64) } })).status, 401);
  assert.equal((await call("/api/login", { body: { once } })).status, 401, "リンクは1回だけ");
  assert.equal((await call("/", { headers: { Host: `evil.example:${p.port}` } })).status, 403);
  assert.equal((await api("/api/answer", {}, { Origin: "http://127.0.0.1:3000" })).status, 403);
  assert.equal((await api("/api/answer", {}, { "Content-Type": "text/plain" })).status, 415);
  assert.equal((await call("/api/answer", { body: {}, headers: { Origin: "" } })).status, 403);
  assert.equal((await api("/api/answer", "{")).status, 400);
  assert.equal((await api("/api/answer", "x".repeat(300 * 1024)).catch(() => ({ status: 413 }))).status, 413);
  assert.equal((await api("/api/state")).status, 200);
  assert.equal((await api("/api/constructor")).status, 404);
  const page = await call("/");
  assert.match(page.headers["content-security-policy"], /frame-ancestors 'none'/);
  assert.ok(!fs.readFileSync(asks.panelFile(root), "utf8").includes(key), "鍵はファイルに残さない");
});

test("お願い → 画面で承認 → AI が結果を受け取る", async (t) => {
  const root = waiting();
  assert.match(ask(root, "request").err, /管理画面が開いていません/);
  const { api, p } = await open(t, root);
  const r = ask(root, "request", "--note", "ログインできるようにする");
  assert.equal(r.code, 3, r.err);
  assert.match(r.out, /まだ答えが出ていません/);
  const denied = h.ask(root, "001", "request");
  assert.ok(denied.denied);
  assert.match(denied.reason, /state\.js ask/);
  const d = (await api(`/api/ask?key=${ID}`)).json.data;
  assert.equal(d.note, "ログインできるようにする");
  assert.match(d.docs[0].text, /ログイン/);
  assert.equal(L.feature(root).approved.length, 0);
  assert.equal((await reply(api, ID, { answer: "approve", comment: "よい" })).status, 200);
  const f = L.feature(root);
  assert.deepEqual(f.approved, ["request"]);
  assert.equal(f.phase, "requirements");
  assert.equal(f.history.at(-1).comment, "よい");
  const got = ask(root, "request");
  assert.equal(got.code, 0, got.err);
  assert.match(got.out, /承認[\s\S]*人のコメント: よい/);
  assert.equal((await api("/api/answer", { key: ID, n: d.n, digest: d.digest, answer: "approve" })).status, 409, "同じお願いに2回は答えられない");
  p.close();
  assert.equal(h.ask(root, "001", "spec").reason.includes("state.js ask"), false, "閉じたら、ターミナルの質問に戻る");
});

test("待っている間に画面で答えると、その場で結果が出る", async (t) => {
  const root = waiting();
  const { api } = await open(t, root);
  const child = spawn(process.execPath, [path.join(__dirname, "../scripts/state.js"), "ask", "request", "--wait", "40"], { cwd: root });
  let out = "";
  child.stdout.on("data", (x) => (out += x));
  const closed = new Promise((res) => child.on("close", res));
  for (let i = 0; i < 100 && !asks.open(h.state(root)).length; i++) await new Promise((res) => setTimeout(res, 100));
  assert.equal((await reply(api, ID, { answer: "revise" })).status, 400, "修正には理由が要る");
  assert.equal((await reply(api, ID, { answer: "revise", comment: "言葉を直す" })).status, 200);
  assert.equal(await closed, 0);
  assert.match(out, /言葉を直す/);
  assert.equal(L.feature(root).phase, "request");
});

test("読んだあとに文書が変わったら、承認できない", async (t) => {
  const root = waiting();
  const { api } = await open(t, root);
  ask(root, "request");
  const d = (await api(`/api/ask?key=${ID}`)).json.data;
  const file = path.join(root, "specs", ID, "request.md");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("ホーム画面が表示される。", "一覧の画面が表示される。"));
  const r = await api("/api/answer", { key: ID, n: d.n, digest: d.digest, answer: "approve" });
  assert.equal(r.status, 409);
  assert.match(r.json.error, /中身が変わりました/);
  assert.equal(L.feature(root).approved.length, 0);
  assert.ok((await api(`/api/ask?key=${ID}`)).json.data.changed);
});

test("高リスクの計画は、4点がそろい、4つとも確かめるまで承認できない", async (t) => {
  const root = L.lightProject();
  L.at(root, "plan", { approved: ["request", "requirements", "spec"], risk_forced: "テスト" });
  L.doc(root, "requirements.md");
  L.doc(root, "spec.md");
  L.doc(root, "plan.md");
  h.writeVerdict(root, "plan-verdict.md", "ai-dev:plan-check", "判定: 合格\n");
  const { api } = await open(t, root);
  assert.match(ask(root, "plan").err, /4点が要ります/);
  const r = ask(root, "plan", "--intent", "a", "--impact", "b", "--tests", "c", "--findings", "d");
  assert.equal(r.code, 3, r.err);
  assert.equal((await reply(api, ID, { answer: "approve", confirmed: ["intent"] })).status, 400);
  assert.equal((await reply(api, ID, { answer: "approve", confirmed: Object.keys(asks.POINTS) })).status, 200);
  assert.ok(L.feature(root).approved.includes("plan"));
});

test("受け入れの項目を画面で記録し、差し戻しでは戻り先も決まる", async (t) => {
  const root = L.inReview();
  L.at(root, "acceptance", { approved: ["request", "requirements", "spec", "plan", "tasks", "implement", "review"] });
  L.doc(root, "review.md", { manual: "| AC | 理由 |\n| --- | --- |\n| 001-AC-01-01 | 見た目なので |" });
  L.edit(root, (f) => review.writeAcceptance(root, ID, f));
  const { api } = await open(t, root);
  const state = h.state(root);
  // トレースを整える手間を省き、お願いだけを直接置く。
  state.asks = { [ID]: { n: "n1", at: new Date().toISOString(), kind: "acceptance", target: null, note: "", points: {}, digest: asks.digest(root, ID, "acceptance") } };
  fs.writeFileSync(path.join(root, ".ai-dev/state.json"), JSON.stringify(state));
  const d = (await api(`/api/ask?key=${ID}`)).json.data;
  assert.ok(d.items.length);
  const item = d.items[0].id;
  assert.equal((await api("/api/verify", { key: ID, item, result: "fail", reason: "" })).status, 400);
  assert.equal((await api("/api/verify", { key: ID, item: "999-AC-01-01", result: "pass" })).status, 400);
  assert.equal((await api("/api/verify", { key: ID, item, result: "fail", reason: "押せない" })).status, 200);
  assert.equal(L.feature(root).acceptance_checks[item].note, "押せない");
  assert.equal((await reply(api, ID, { answer: "approve" })).status, 409);
  assert.equal((await reply(api, ID, { answer: "reject", comment: "直して" })).status, 400, "戻り先が要る");
  assert.equal((await reply(api, ID, { answer: "reject", comment: "直して", to: "spec" })).status, 200);
  const f = L.feature(root);
  assert.equal(f.phase, "spec");
  assert.ok(!f.rewind_pending && !f.approved.includes("spec"));
});

test("足したステップが終わるまで先へ進めず、差し戻すとやり直しになる", async (t) => {
  const root = waiting();
  const { api, p } = await open(t, root);
  const list = [{ id: "x1", after: "a1", title: "部長に見せる", kind: "approve", who: "AI" }, { id: "x2", after: "a2", title: "用語を調べる", kind: "step", who: "AI" }];
  assert.equal((await api("/api/flow", { id: ID, base: [], flow: [{ ...list[0], after: "f2" }] })).status, 400, "受け入れの承認より後ろには置けない");
  assert.equal((await api("/api/flow", { id: ID, base: [], flow: list, forNew: true })).status, 200);
  assert.equal((await api("/api/flow", { id: ID, base: [], flow: [] })).status, 409, "古い画面からは保存できない");
  assert.equal(L.feature(root).flow[0].who, "人", "承認は人だけ");
  assert.equal(h.state(root).flow_default.length, 2);
  assert.match(ask(root, "request").err, /部長に見せる/);
  assert.match(h.node(root, "state.js", ["step", "x1"]).err, /人が行います/);
  assert.equal(ask(root, "step", "x1").code, 3);
  assert.equal((await reply(api, ID, { answer: "done" })).status, 200);
  assert.equal(ask(root, "step", "x1").code, 0);
  assert.equal(ask(root, "request").code, 3);
  assert.equal((await reply(api, ID, { answer: "approve" })).status, 200);
  p.close();
  assert.equal(h.node(root, "state.js", ["start"]).code, 0);
  assert.match(h.node(root, "state.js", ["advance"]).err, /用語を調べる/);
  assert.equal(h.node(root, "state.js", ["step", "x2", "--note", "調べた"]).code, 0);
  const f = L.feature(root);
  assert.equal(f.flow_done.x2.by, "AI");
  assert.throws(() => flow.validate([list[1]], f), /もう過ぎた所/);
  flow.reopen(f, "requirements");
  assert.deepEqual(Object.keys(f.flow_done), ["x1"]);
});

test("足したステップは、ターミナルの質問でも答えられる", () => {
  const root = waiting();
  L.edit(root, (f) => (f.flow = [{ id: "x1", after: "a1", title: "見せる", kind: "step", who: "人" }]));
  const q = "[step:001:x1] 見せるは終わりましたか？";
  const ti = { questions: [{ question: q, header: "確認", options: [], multiSelect: false }] };
  assert.equal(h.hook(root, "pre-tool.js", { tool_name: "AskUserQuestion", tool_input: ti }).denied, false);
  const answer = (a) => h.hook(root, "post-tool.js", { tool_name: "AskUserQuestion", tool_input: { ...ti, answers: { [q]: a } }, tool_response: { answers: { [q]: a } } }).context;
  assert.match(answer("済んでいない"), /まだ終わっていません/);
  assert.ok(!L.feature(root).flow_done);
  assert.match(answer("済み"), /記録しました/);
  assert.ok(h.hook(root, "pre-tool.js", { tool_name: "AskUserQuestion", tool_input: ti }).denied);
});

test("機能台帳を画面で直して承認する", async (t) => {
  const root = L.lightProject();
  const { api } = await open(t, root);
  assert.equal((await api("/api/ledger/start", {})).status, 200);
  const dig = async () => (await api("/api/state")).json.data.ledger.digest;
  const items = [{ slug: "login", goal: "ログイン|する", deps: [] }, { slug: "cart", goal: "買う", deps: ["login"] }];
  assert.equal((await api("/api/ledger", { digest: "x", items })).status, 409);
  assert.equal((await api("/api/ledger", { digest: await dig(), items: [items[1], items[0]] })).status, 400, "依存が上にない");
  assert.equal((await api("/api/ledger", { digest: await dig(), items })).status, 200);
  assert.equal((await api("/api/ledger", { digest: await dig(), items: [] })).status, 400, "作り始めた機能は消せない");
  assert.equal((await api("/api/answer", { key: "features", digest: await dig(), answer: "approve" })).status, 200);
  const d = (await api("/api/state")).json.data;
  assert.ok(d.ledger.approved);
  assert.equal(d.ledger.next, null, "依存する機能が終わるまで、次は始められない");
});

test("設定を変える: 正しくない値は断り、ほかの項目は残す", async (t) => {
  const root = L.lightProject();
  const { api } = await open(t, root);
  const base = (await api("/api/state")).json.data.settings;
  for (const set of [{ test_command: "" }, { lint_command: "a\nb" }, { coverage_min: 101 }, { max_parallel: 0 }, { merge_by: "ai" }, { phase_profiles: { plan: "ない" } }]) assert.equal((await api("/api/settings", { base, set })).status, 400, JSON.stringify(set));
  assert.equal((await api("/api/settings", { base, set: { coverage_min: 90, high_paths: ["src/pay/", "src/pay/"], allowed_mcp: ["mcp__a__b"], phase_profiles: { plan: "stable" } } })).status, 200);
  const cfg = JSON.parse(h.read(root, ".ai-dev/config.json"));
  assert.equal(cfg.coverage_min, 90);
  assert.deepEqual(cfg.risk.high_paths, ["src/pay/"]);
  assert.deepEqual(cfg.fences.allowed_mcp, ["mcp__a__b"]);
  assert.equal(cfg.phase_profiles.plan, "stable");
  assert.equal(cfg.merge_by, "human");
  assert.equal((await api("/api/settings", { base, set: { coverage_min: 50 } })).status, 409, "古い画面からは保存できない");
});

test("文書とモックは、決まった場所のものだけを開く", async (t) => {
  const root = waiting();
  L.write(root, `specs/${ID}/ui/mock.html`, "<script>1</script>");
  const { api, call } = await open(t, root);
  for (const q of [`id=${ID}&name=../../.ai-dev/config.json`, `id=../x&name=request.md`, `id=__proto__&name=request.md`]) assert.ok([400, 404].includes((await api(`/api/doc?${q}`)).status), q);
  assert.equal((await api(`/api/doc?id=${ID}&name=request.md`)).status, 200);
  const { url } = (await api("/api/mock", { id: ID })).json;
  const m = await call(url);
  assert.equal(m.status, 200);
  assert.match(m.headers["content-security-policy"], /^sandbox allow-scripts;/);
  assert.equal((await call(url.replace("mock.html", "..%2Frequest.md"))).status, 404);
  assert.equal((await call(url.replace("mock.html", "..%2F..%2F..%2F.ai-dev%2Fconfig.json"))).status, 404);
  assert.equal((await call(`/mock/${"0".repeat(32)}/mock.html`)).status, 404);
});

test("画面からテストを動かし、件数を残す", async (t) => {
  const root = L.lightProject();
  const cfg = path.join(root, ".ai-dev/config.json");
  fs.writeFileSync(path.join(root, "fake.js"), 'console.log("# tests 5\\n# fail 1");process.exitCode=1');
  fs.writeFileSync(cfg, JSON.stringify({ ...JSON.parse(fs.readFileSync(cfg, "utf8")), test_command: "node fake.js" }));
  const { api } = await open(t, root);
  assert.equal((await api("/api/test", {})).status, 200);
  let d;
  for (let i = 0; i < 100; i++) {
    d = (await api("/api/test")).json.data;
    if (!d.running) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(d.result.ok, false);
  assert.deepEqual(d.result.tests, { total: 5, failed: 1 });
  assert.deepEqual((await api("/api/state")).json.data.tests, { total: 5, failed: 1 });
});

test("AI は画面を起動できず、答えを記録する部品も動かせない。止めた記録には中身を残さない", async (t) => {
  const root = L.lightProject();
  const pre = (tool_name, tool_input) => h.hook(root, "pre-tool.js", { tool_name, tool_input });
  for (const command of ["node /x/ai-dev/scripts/panel.js", "CLAUDECODE= node scripts\\panel.js", "cd /x/scripts && node panel.js", "echo '{}' | node /x/scripts/hooks/post-tool.js", "cd /x/scripts/hooks; node ./post-tool.js", "node -e \"require('/x/scripts/lib/decide')\""]) assert.ok(pre("Bash", { command }).denied, command);
  for (const command of ["node panel.js", "node --test tests/panel.test.js", "node /x/scripts/state.js show"]) assert.ok(!pre("Bash", { command }).denied, command);
  pre("Bash", { command: "git push origin SECRET-VALUE" });
  const { p } = await open(t, root);
  assert.ok(pre("mcp__claude-in-chrome__navigate", { url: `http://127.0.0.1:${p.port}/` }).denied);
  assert.ok(pre("mcp__claude-in-chrome__navigate", { url: `localhost:${p.port}` }).denied);
  const log = (await data.overview(root)).log.filter((e) => e.kind === "fence");
  assert.ok(log.length >= 8);
  assert.ok(!JSON.stringify(log).includes("SECRET"));
  const r = spawnSync(process.execPath, [path.join(__dirname, "../scripts/panel.js"), "--no-open"], { cwd: root, encoding: "utf8", env: { ...process.env, CLAUDECODE: "1" } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Claude Code の中からは起動できません/);
});

test("画面のプロセスが落ちていたら、開いていないとみなす", () => {
  const root = L.lightProject();
  const dead = spawnSync(process.execPath, ["-e", "0"]).pid;
  fs.writeFileSync(asks.panelFile(root), JSON.stringify({ pid: dead, port: 1, at: new Date().toISOString() }));
  assert.equal(asks.livePanel(root), null);
  fs.writeFileSync(asks.panelFile(root), JSON.stringify({ pid: process.pid, port: 1, at: new Date(Date.now() - 60000).toISOString() }));
  assert.equal(asks.livePanel(root), null);
});

test("集計: テストの件数・CI の結果・週ごとの完了・フェーズの日数", () => {
  assert.deepEqual(review.parseTestCount("ℹ tests 12\nℹ fail 0"), { total: 12, failed: 0 });
  assert.deepEqual(review.parseTestCount("==== 2 failed, 5 passed in 1.2s ===="), { total: 7, failed: 2 });
  assert.deepEqual(review.parseTestCount("Tests:       1 failed, 3 passed, 4 total"), { total: 4, failed: 1 });
  assert.equal(review.parseTestCount("ok"), null);
  assert.deepEqual(data.countChecks([{ conclusion: "SUCCESS" }, { conclusion: "FAILURE" }, { status: "IN_PROGRESS", conclusion: "" }, { state: "PENDING" }]), { ok: 1, ng: 1, wait: 2 });
  const f = { status: "done", created_at: "2026-12-01T00:00:00Z", history: [{ at: "2026-12-03T00:00:00Z", phase: "request", decision: "approve" }, { at: "2026-12-09T12:00:00Z", phase: "acceptance", decision: "approve" }] };
  const w = data.weekly({ features: { a: f } }, new Date("2026-12-16T12:00:00Z"));
  assert.deepEqual([w.length, w[0].total, w[6].total, w[7].total], [8, 0, 1, 1]);
  const d = data.phaseDays({ features: { a: f } });
  assert.deepEqual([d[0].days, d[1].days, d[5].days], [2, null, 6.5]);
  const quick = { created_at: "2026-12-01T00:00:00Z", history: [{ at: "2026-12-01T00:03:00Z", phase: "request", decision: "approve" }] };
  assert.ok(data.phaseDays({ features: { a: quick } })[0].days > 0, "数分で終わった工程も、記録なしにしない");
});

test("GitHub の状態: リモートがないときも、止まらずに「まだ」と出る", async () => {
  const root = L.lightProject();
  const g = await data.github(root, ID, false);
  assert.equal(g.branch, "feature/001-login");
  assert.equal(g.cells.length, 4);
  assert.equal(g.cells[0].title, "push");
});

test("GitHub の状態: push・CI・PR・main とのずれを数える", { skip: process.platform === "win32" && "偽の gh をシェルで作るため" }, async (t) => {
  const root = L.lightProject();
  const remote = fs.mkdtempSync(path.join(require("os").tmpdir(), "ai-dev-remote-"));
  h.git(remote, "init", "-q", "--bare");
  h.git(root, "checkout", "-q", "-B", "feature/001-login");
  h.git(root, "remote", "add", "origin", remote);
  h.git(root, "push", "-q", "origin", "main", "feature/001-login");
  L.commitAll(root, "まだ手元だけ");
  h.git(root, "push", "-q", "origin", "feature/001-login:main");
  h.git(root, "branch", "-f", "main", "HEAD");
  const bin = fs.mkdtempSync(path.join(require("os").tmpdir(), "ai-dev-gh-"));
  const old = process.env.PATH;
  t.after(() => (process.env.PATH = old));
  process.env.PATH = `${bin}:${old}`;
  const gh = (prs) => fs.writeFileSync(path.join(bin, "gh"), `#!/bin/sh\ncat <<'X'\n${JSON.stringify(prs)}\nX\n`, { mode: 0o755 });
  const pr = { number: 7, title: "x", state: "OPEN", isDraft: true, url: "https://github.com/a/b/pull/7", comments: [{}], reviews: [], statusCheckRollup: [{ conclusion: "SUCCESS" }, { conclusion: "FAILURE" }] };
  const values = async () => Object.fromEntries((await data.github(root, ID, true)).cells.map((c) => [c.title, c.value]));
  gh([pr]);
  assert.deepEqual(await values(), { push: "1件がまだ手元だけ", CI: "2件のうち1件が失敗", PR: "#7 下書き・コメント1件", "main とのずれ": "なし" });
  // ほかの人の変更が main に入った
  h.git(root, "checkout", "-q", "main");
  L.commitAll(root, "ほかの変更");
  h.git(root, "push", "-q", "origin", "main");
  gh([]);
  assert.deepEqual(await values(), { push: "1件がまだ手元だけ", CI: "PRを作ると動く", PR: "まだない", "main とのずれ": "1件遅れている" });
  gh([{ ...pr, state: "MERGED", statusCheckRollup: [{ conclusion: "SUCCESS" }] }]);
  const g = await data.github(root, ID, false);
  assert.ok(g.merged && g.cells.every((c) => c.level === "ok"));
});

test("要望の最初の1文だけを機能の説明にする", () => {
  const root = L.lightProject();
  const f = path.join(root, "specs", ID, "request.md");
  const text = fs.readFileSync(f, "utf8");
  const goal = (want) => {
    fs.writeFileSync(f, text.replace(/(<!-- EDIT:want -->)[\s\S]*?(<!-- \/EDIT:want -->)/, (m, a, b) => `${a}\n${want}\n${b}`));
    return data.overview(root).features.find((x) => x.id === ID).goal;
  };
  assert.equal(goal("`node a.js` と打つと金額が出る。端数は切り捨てる。"), "node a.js と打つと金額が出る");
  assert.equal(goal("あ".repeat(100)), `${"あ".repeat(79)}…`);
});

test("実装の最後に足した AI の作業では、文書だけを書ける。終えるまでレビューへ進めない", () => {
  const root = L.lightProject();
  L.edit(root, (f) => Object.assign(f, { phase: "implement", status: "in_progress", tdd: { "001-T-01": { step: "done" } }, flow: [{ id: "x1", after: "d4", title: "README を書く", kind: "step", who: "AI" }] }));
  const denied = (rel) => h.hook(root, "pre-tool.js", { tool_name: "Write", tool_input: { file_path: path.join(root, rel), content: "x" } }).denied;
  assert.equal(denied("README.md"), false);
  for (const rel of ["src/a.js", "tests/a.test.js", "CLAUDE.md", "sub/AGENTS.md", ".github/copilot-instructions.md"]) assert.equal(denied(rel), true, rel);
  assert.equal(data.overview(root).features.find((x) => x.id === ID).nowTitle, "README を書く");
  assert.match(flow.blocker(L.feature(root), "implement"), /README を書く/);
  assert.equal(flow.blocker(L.feature(root), "review"), null, "レビューには持ちこさない");
  assert.equal(h.node(root, "state.js", ["step", "x1", "--note", "書いた"]).code, 0);
  assert.equal(denied("README.md"), true, "作業が終わったら書けない");
  L.edit(root, (f) => Object.assign(f, { phase: "review", flow_done: {} }));
  assert.equal(denied("README.md"), true, "レビュー中は書けない");
  assert.deepEqual(["a1", "a2", "b1", "b5", "c4", "c5", "d4", "e3", "e4", "f1", "f2"].map(flow.gatePhase), ["request", "requirements", "requirements", "plan", "tasks", "tasks", "implement", "review", "acceptance", "acceptance", null]);
});

test("UI設計の間は、仕様がまだ始まっていなくても、UI設計の状態を出す", () => {
  const root = L.lightProject();
  const status = (ui) => {
    L.edit(root, (f) => Object.assign(f, { phase: "spec", status: "not_started", ui }));
    return data.overview(root).features.find((x) => x.id === ID).status;
  };
  assert.deepEqual([undefined, { status: "in_progress" }, { status: "paused" }, { status: "approved" }].map(status), ["not_started", "in_progress", "paused", "not_started"]);
});
