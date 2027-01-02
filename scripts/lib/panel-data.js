// 管理画面に出す中身を、state.json・成果物・git から集める（読むだけ。状態は変えない）。
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const c = require("./common");
const asks = require("./asks");
const features = require("./features");
const fenceLog = require("./fence-log");
const flow = require("./flow");
const profile = require("./profile");
const review = require("./review");
const risk = require("./risk");
const tdd = require("./tdd");
const verdict = require("./verdict");
const { editBlock } = require("./trace");

const DAY = 24 * 60 * 60 * 1000;
const DOC_MAX = 400 * 1024;

// specs/<機能ID>/ の成果物を読む。なければ null。長すぎるものは途中まで。
function readDoc(root, id, name) {
  const file = path.join(root, "specs", id, name);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8").slice(0, DOC_MAX) : null;
}

// 今いるステップ（もとからのステップの ID）。完了していれば、反映のステップ。
function baseNow(root, state, id) {
  const f = state.features[id];
  const ask = (state.asks || {})[id];
  const asked = (kind) => !!ask && ask.kind === kind;
  if (f.status === "done") return fs.existsSync(path.join(root, "specs", id, "pr.md")) ? "f4" : "f3";
  if (c.uiPending(f)) return "b3";
  const active = Object.values(f.tdd || {}).find((e) => tdd.ACTIVE.includes(e.step));
  switch (f.phase) {
    case "request":
      return asked("request") ? "a2" : "a1";
    case "requirements":
      return "b1";
    case "spec":
      return asked("spec") ? "b5" : f.status === "not_started" ? "b2" : "b4";
    case "plan":
      if (asked("plan")) return "c4";
      if (!fs.existsSync(path.join(root, "specs", id, c.featureFile(root, id, "plan-verdict.md")))) return "c1";
      return verdict.planBlocker(root, id, f) ? "c2" : "c3";
    case "tasks":
      return "c5";
    case "implement":
      if (active) return { red: "d1", green: "d2", refactor: "d3" }[active.step];
      return f.tdd && Object.keys(f.tdd).length && !tdd.remaining(f).length ? "d4" : "d1";
    case "review":
      if (asked("review")) return "e4";
      if (!f.review_check) return "e1";
      return fs.existsSync(path.join(root, "specs", id, c.featureFile(root, id, "review-verdict.md"))) ? "e3" : "e2";
    default:
      return asked("acceptance") ? "f2" : "f1";
  }
}

// 機能の進み具合を、フローのステップごとの状態（done・now・todo・skip）にする。
function progress(root, state, id) {
  const f = state.features[id];
  const list = flow.order(f);
  let now = list.findIndex((s) => s.id === baseNow(root, state, id));
  // 手前に、まだ終わっていない足したステップがあれば、そこが今いる所。
  // 人にお願いしている足したステップと、タスクがすべて終わったあとの実装の最後のステップも、今いる所とする。
  const ask = (state.asks || {})[id];
  const rest = list[now].id === "d4";
  const extra = list.findIndex((s, i) => s.extra && !flow.isDone(f, s.id) && s.gate === f.phase && (i < now || rest || (ask && ask.kind === "step" && ask.target === s.id)));
  if (extra >= 0 && f.status !== "done") now = extra;
  const last = (phase) => f.history.filter((h) => h.phase === phase && ["approve", "auto"].includes(h.decision)).pop();
  const at = c.PHASES.indexOf(f.phase);
  const steps = list.map((s, i) => {
    const passed = i < now || (i !== now && !s.extra && c.PHASES.indexOf(s.phase) < at);
    let st = i === now ? "now" : passed ? "done" : "todo";
    if (st === "done" && s.id === "b3" && !f.ui) st = "skip";
    if (st === "done" && s.id === "c4" && (last("plan") || {}).decision === "auto") st = "skip";
    if (st === "done" && s.id === "e4" && (last("review") || {}).decision === "auto") st = "skip";
    if (s.extra) st = flow.isDone(f, s.id) ? "done" : i === now ? "now" : "todo";
    return { id: s.id, title: s.title, who: s.who, kind: s.kind, after: s.after, extra: !!s.extra, skip: s.skip, back: s.back, group: flow.groupOf(s.phase), state: st };
  });
  return { steps, now: steps[now].id };
}

// 機能の説明（台帳の「できるようになること」。なければ要望書の最初の行）。
function goalOf(root, state, id) {
  const item = ((state.feature_list && state.feature_list.items) || []).find((x) => x.slug === id.slice(4));
  if (item) return item.goal;
  const text = editBlock(readDoc(root, id, "request.md") || "", "want").replace(/<!--[\s\S]*?-->/g, "").trim();
  // 最初の1文だけを見せる。長いときは、切ったことが分かるように「…」を付ける
  const line = text.split("\n")[0].replace(/^[-*・\s]+/, "").replace(/`/g, "");
  const first = line.split("。")[0];
  return first.length > 80 ? `${first.slice(0, 79)}…` : first;
}

// 受け入れまで終わった時刻。
function doneAt(f) {
  const h = f.status === "done" && f.history.filter((x) => x.phase === "acceptance" && x.decision === "approve").pop();
  return h ? h.at : null;
}

// 一覧に出す、機能1つの要約。
function featureSummary(root, state, id) {
  const f = state.features[id];
  const { steps, now } = progress(root, state, id);
  const ask = asks.open(state).find((a) => a.key === id);
  const step = steps.find((s) => s.id === now);
  return {
    id,
    num: id.slice(0, 3),
    name: id.slice(4),
    goal: goalOf(root, state, id),
    current: id === state.current,
    phase: f.phase,
    phaseLabel: c.PHASE_LABELS[f.phase],
    group: f.status === "done" ? flow.GROUPS.length : flow.groupOf(f.phase),
    // UI設計の間は、仕様の工程がまだ始まっていなくても、UI設計の状態を見せる
    status: f.status !== "done" && c.uiPending(f) ? f.ui.status : f.status,
    done: f.status === "done",
    doneAt: doneAt(f),
    ask: ask ? { kind: ask.kind, target: ask.target, at: ask.at } : null,
    nowTitle: step.title,
    nowWho: step.who,
    steps,
    flow: flow.extras(f),
    check: (f.check_runs || (f.review_check ? [f.review_check] : [])).slice(-1).map((r) => ({ at: r.at, ok: r.ok, tests: r.tests || null, coverage: r.coverage ?? null }))[0] || null,
    findings: readDoc(root, id, "review.md") === null ? null : review.listFindings(root, id).length,
    tasks: Object.values(f.tdd || {}).reduce((a, e) => ({ done: a.done + (e.step === "done" ? 1 : 0), all: a.all + 1 }), { done: 0, all: 0 }),
    stuck: Object.keys(f.tdd || {}).filter((t) => f.tdd[t].stuck),
    note: f.resume_note,
    fixOf: f.fix_of || null,
    hasDocs: fs.existsSync(path.join(root, "specs", id)),
    riskForced: !!f.risk_forced,
  };
}

// 機能台帳（docs/features.md）の一覧と、作った機能のつながり。
function ledger(root, state) {
  const text = features.read(root);
  if (!text) return { exists: false, items: [], errors: [], approved: false };
  const { items, errors } = features.check(root, text);
  return {
    exists: true,
    errors,
    approved: features.isApproved(state, text),
    digest: asks.digest(root, asks.LIST_KEY, "features"),
    items: items.map((it) => ({ slug: it.slug, goal: it.goal, deps: it.deps, id: features.findId(state, it.slug) })),
    next: (features.nextItem(state, items) || {}).slug || null,
  };
}

// 週ごとの、受け入れまで終わった機能の合計（直近8週）。
function weekly(state, today = new Date()) {
  const monday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - ((today.getDay() + 6) % 7));
  const ends = Object.values(state.features).map(doneAt).filter(Boolean).map(Date.parse);
  return Array.from({ length: 8 }, (_, i) => {
    const from = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() - 7 * (7 - i));
    const to = new Date(from.getFullYear(), from.getMonth(), from.getDate() + 7).getTime();
    return { week: `${from.getMonth() + 1}/${from.getDate()}`, total: ends.filter((t) => t < to).length };
  });
}

// フェーズごとの平均日数。工程が終わった時刻の差を、機能ごとに足して平均する。
function phaseDays(state) {
  const sum = flow.GROUPS.map(() => 0);
  const count = flow.GROUPS.map(() => 0);
  for (const f of Object.values(state.features)) {
    let prev = Date.parse(f.created_at || (f.history[0] || {}).at);
    const own = new Map();
    for (const h of f.history) {
      if (!["approve", "auto", "fix"].includes(h.decision) || !c.PHASES.includes(h.phase)) continue;
      const at = Date.parse(h.at);
      const g = flow.groupOf(h.phase);
      own.set(g, (own.get(g) || 0) + Math.max(0, at - prev));
      prev = at;
    }
    for (const [g, ms] of own) {
      sum[g] += ms / DAY;
      count[g]++;
    }
  }
  return flow.GROUPS.map((g, i) => ({ name: g.name, days: count[i] ? Math.round((sum[i] / count[i]) * 1e4) / 1e4 : null }));
}

const DECISIONS = { approve: "承認した", reject: "差し戻した", revise: "修正を頼んだ", pause: "一時中断にした", other: "答えた（記録は変えていない）", rewind: "戻り先を選んだ", retry: "止まったタスクに答えた", step: "足したステップを終えた", auto: "機械の確認が通り、次へ進んだ", fix: "不合格なので、実装に戻った" };
const TDD_EVENTS = { start: "タスクを始めた", red: "失敗するテストを書いた", green: "テストを通した", refactor: "コードを整えた", back: "テストを書き直しに戻った", "reset-base": "コードの基準を取り直した", "red-waived": "失敗するテストを免除した", join: "作業を合流した" };

// 操作の記録（人の答え・機械の判定・タスクの進み・柵が止めたこと）を、新しい順に並べる。
function log(root, state, limit = 400) {
  const out = [];
  for (const [id, f] of Object.entries(state.features)) {
    for (const h of f.history) {
      const who = ["auto", "fix"].includes(h.decision) ? "機械" : h.decision === "step" && !h.answer ? "AI" : "人";
      out.push({ at: h.at, who, feature: id, text: `${h.decision === "step" ? `「${h.step}」を終えた` : `${(c.PHASE_LABELS[h.phase] || h.phase).split("（")[0]}を${DECISIONS[h.decision] || h.decision}`}`, detail: h.comment || (["rewind", "retry"].includes(h.decision) ? h.answer : ""), kind: "answer" });
    }
    for (const [item, v] of Object.entries(f.acceptance_checks || {})) out.push({ at: v.at, who: "人", feature: id, text: `${item} を「${v.result === "pass" ? "合格" : "不合格"}」にした`, detail: v.note, kind: "answer" });
    for (const [task, e] of Object.entries(f.tdd || {})) for (const h of e.history || []) if (h.at) out.push({ at: h.at, who: "AI", feature: id, text: `${task} ${TDD_EVENTS[h.event] || h.event}`, detail: h.reason || "", kind: "task" });
    for (const r of f.check_runs || []) out.push({ at: r.at, who: "機械", feature: id, text: `レビューの機械チェック：${r.ok ? "問題なし" : `問題 ${r.errors}件`}`, detail: "", kind: "check" });
  }
  for (const h of (state.feature_list && state.feature_list.history) || []) out.push({ at: h.at, who: "人", feature: "", text: `機能台帳を${DECISIONS[h.decision] || h.decision}`, detail: h.comment || "", kind: "answer" });
  for (const e of state.events || []) out.push({ at: e.at, who: e.who, feature: e.feature || "", text: e.text, detail: e.detail || "", kind: e.kind || "answer" });
  for (const x of fenceLog.read(root)) out.push({ at: x.at, who: "柵", feature: "", text: `AI の操作（${x.tool}）を止めた`, detail: x.reason.replace(/^\[ai-dev\]\s*/, ""), kind: "fence" });
  return out.sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, limit);
}

// 人が画面で変えられる設定の、今の値。
function settings(root) {
  const cfg = c.loadConfig(root) || {};
  const fences = cfg.fences || {};
  const phases = Object.keys(profile.DEFAULT_PHASE_PROFILES);
  return {
    test_command: cfg.test_command || "",
    test_file_command: cfg.test_file_command || "",
    lint_command: cfg.lint_command || "",
    coverage_command: cfg.coverage_command || "",
    coverage_min: Number.isFinite(Number(cfg.coverage_min)) ? Number(cfg.coverage_min) : 80,
    max_parallel: cfg.max_parallel || 1,
    question_context: cfg.question_context || "",
    high_paths: (cfg.risk && cfg.risk.high_paths) || [],
    allowed_mcp: fences.allowed_mcp || [],
    real_db: fences.real_db || [],
    secret_files: fences.secret_files || [],
    profiles: Object.entries({ ...profile.DEFAULT_PROFILES, ...(cfg.profiles || {}) }).map(([key, p]) => ({ key, label: p.label || key, model: p.model || "" })),
    phase_profiles: phases.map((p) => {
      const own = cfg.phase_profiles || {};
      return { phase: p, label: c.PHASE_LABELS[p].split("（")[0], value: own[p] || (p === "ui" && own.design) || profile.DEFAULT_PHASE_PROFILES[p] };
    }),
  };
}

// すべての画面で使う、全体の様子。
function overview(root) {
  const state = c.loadState(root);
  const ids = Object.keys(state.features).sort();
  const list = ids.map((id) => featureSummary(root, state, id));
  const checks = Object.values(state.features).flatMap((f) => f.check_runs || (f.review_check ? [f.review_check] : []));
  const runs = [...checks, ...(state.test_runs || [])].sort((a, b) => (a.at < b.at ? -1 : 1));
  const lastOf = (key) => [...runs].reverse().find((r) => r[key] !== null && r[key] !== undefined);
  return {
    app: path.basename(root),
    features: list,
    asks: asks.open(state).map((a) => ({ key: a.key, n: a.n, kind: a.kind, target: a.target, at: a.at })),
    ledger: ledger(root, state),
    groups: flow.GROUPS.map((g) => g.name),
    flowDefault: state.flow_default || [],
    weekly: weekly(state),
    phaseDays: phaseDays(state),
    tests: (lastOf("tests") || {}).tests || null,
    testsAt: (lastOf("tests") || {}).at || null,
    coverage: (lastOf("coverage") || {}).coverage ?? null,
    runs: runs.slice(-30).map((r) => ({ at: r.at, ok: r.ok, tests: r.tests || null, coverage: r.coverage ?? null })),
    settings: settings(root),
    log: log(root, state),
  };
}

// お願い1件の中身（人が答える前に読むもの）。
function askDetail(root, key) {
  const state = c.loadState(root);
  const a = asks.open(state).find((x) => x.key === key);
  if (!a) return null;
  const f = state.features[key];
  const plain = ["rewind", "retry", "step", "features"].includes(a.kind);
  const why = asks.blocker(root, state, key, a.kind, a.target) || (["review", "acceptance"].includes(a.kind) ? review.approvalBlocker(root, key, f, a.kind) : null);
  const assessed = ["plan", "review"].includes(a.kind) ? risk.assess(root, key, f, a.kind) : null;
  return {
    key,
    n: a.n,
    at: a.at,
    kind: a.kind,
    target: a.target,
    note: a.note,
    points: assessed && assessed.level === "high" ? Object.entries(asks.POINTS).map(([k, label]) => ({ key: k, label, text: (a.points || {})[k] || "" })) : [],
    risk: assessed,
    digest: asks.digest(root, key, a.kind),
    changed: asks.digest(root, key, a.kind) !== a.digest,
    blocker: why ? why.replace(/^\[ai-dev\]\s*/, "") : null,
    docs: plain ? [] : asks.docsOf(root, key, a.kind).filter((n) => n.endsWith(".md")).map((name) => ({ name, text: readDoc(root, key, name) })),
    mock: !plain && ["ui", "spec", "acceptance"].includes(a.kind) && fs.existsSync(path.join(root, "specs", key, c.featureFile(root, key, "ui"), "mock.html")),
    items: a.kind === "acceptance" ? acceptanceItems(root, key, f) : [],
    step: a.kind === "step" ? flow.extras(f).find((x) => x.id === a.target) : null,
    rewind: a.kind === "rewind" || a.kind === "review" || a.kind === "acceptance" ? rewindTargets(f) : [],
  };
}

// 差し戻すときに選べる戻り先。
function rewindTargets(f) {
  return [
    { v: "implement", t: "実装（コードを直す）" },
    { v: "tasks", t: "タスク分け（切り方や抜けを直す）" },
    { v: "spec", t: "仕様（振る舞いを直す）" },
    { v: "requirements", t: "要件（要件や条件を直す）" },
    ...(f.ui ? [{ v: "ui", t: "UI設計（画面を直す）" }] : []),
  ];
}

// 受け入れで、人が確かめる項目と、その結果。
function acceptanceItems(root, id, f) {
  const checks = f.acceptance_checks || {};
  const acs = review.listAcs(root, id).filter((a) => a.manual).map((a) => ({ id: a.id, text: a.text, sub: a.reason }));
  const vcs = review.listVisualChecks(root, id).map((v) => ({ id: v.id, text: v.then, sub: `画面幅 ${v.width}・${v.method}` }));
  return [...acs, ...vcs].map((x) => ({ ...x, result: (checks[x.id] || {}).result || "", note: (checks[x.id] || {}).note || "" }));
}

// 機能1つのくわしい中身（レビュー・テスト結果の画面）。
function featureDetail(root, id) {
  const state = c.loadState(root);
  const f = state.features[id];
  if (!f) return null;
  const name = c.featureFile(root, id, "review-verdict.md");
  const text = readDoc(root, id, name);
  const rc = f.review_check || (f.check_runs || []).slice(-1)[0] || null;
  const fresh = f.review_check ? review.checkFresh(root, f) : { ok: false, reason: "" };
  return {
    id,
    acs: review.acsWithTests(root, id, f).map((a) => ({ id: a.id, text: a.text, kind: a.kind, manual: a.manual, tests: a.tests, result: a.manual ? ((f.acceptance_checks || {})[a.id] || {}).result || "" : "" })),
    findings: review.listFindings(root, id).map((x) => ({ ...x, open: review.unresolved(x) })),
    verdict: text === null ? null : { ok: /^判定[:：]\s*合格\s*$/m.test(text), trusted: verdict.trusted(root, id, f, name) },
    check: rc && { ...rc, fresh: fresh.ok || f.status === "done" },
    checksDoc: readDoc(root, id, "review-checks.md"),
    exceptions: tdd.exceptions(f),
    tasks: tdd.allTasks(root, id, f).map((t) => ({ id: t.id, title: t.title, step: ((f.tdd || {})[t.id] || {}).step || "pending", stuck: !!((f.tdd || {})[t.id] || {}).stuck })),
    runs: (f.check_runs || []).map((r) => ({ at: r.at, ok: r.ok, errors: r.errors })),
    fixRounds: f.fix_rounds || 0,
    docs: fs.existsSync(path.join(root, "specs", id)) ? fs.readdirSync(path.join(root, "specs", id)).filter((n) => /^[\w-]+\.md$/.test(n)).sort() : [],
  };
}

// コマンドを動かし、成功したかと出力を返す（画面を止めないように、待たずに動かす）。
function run(root, cmd, args, timeout = 15000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd: root, encoding: "utf8", timeout, maxBuffer: 16 * 1024 * 1024, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1" } }, (err, out) => resolve({ ok: !err, out: String(out || "").trim(), missing: !!err && err.code === "ENOENT" }));
  });
}

// その機能のブランチの名前。記録がなければ、設定の決まりから作る。
function branchOf(root, state, id) {
  const f = state.features[id];
  const cfg = c.loadConfig(root) || {};
  return f.branch || ((cfg.branch_rules && cfg.branch_rules.feature) || "feature/{NNN}-{slug}").replace("{NNN}", id.slice(0, 3)).replace("{slug}", id.slice(4));
}

// CI の結果を数える。
function countChecks(list) {
  const by = { ok: 0, ng: 0, wait: 0 };
  for (const x of list || []) {
    const s = String(x.conclusion || x.state || x.status || "").toUpperCase();
    if (["SUCCESS", "NEUTRAL", "SKIPPED"].includes(s)) by.ok++;
    else if (["FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE", "STALE"].includes(s)) by.ng++;
    else by.wait++;
  }
  return by;
}

// 機能のブランチの、push・CI・PR・main とのずれ。level は ok・ng・none（まだない、または確かめられない）。
async function github(root, id, fetch) {
  const state = c.loadState(root);
  if (!state.features[id]) return null;
  const branch = branchOf(root, state, id);
  if (fetch) await run(root, "git", ["fetch", "--quiet", "origin"], 30000);
  const has = async (ref) => (await run(root, "git", ["rev-parse", "--verify", "-q", ref])).ok;
  const [local, remote, main, gh] = await Promise.all([
    has(`refs/heads/${branch}`),
    has(`refs/remotes/origin/${branch}`),
    (async () => ((await has("refs/remotes/origin/main")) ? "origin/main" : (await has("refs/remotes/origin/master")) ? "origin/master" : null))(),
    run(root, "gh", ["pr", "list", "--head", branch, "--state", "all", "--limit", "5", "--json", "number,title,state,isDraft,url,comments,reviews,statusCheckRollup"]),
  ]);
  const count = async (range) => Number((await run(root, "git", ["rev-list", "--count", range])).out || 0);
  const tip = local ? branch : remote ? `origin/${branch}` : null;
  let prs = null;
  try {
    prs = gh.ok ? JSON.parse(gh.out || "[]") : null;
  } catch {
    prs = null;
  }
  const pr = prs && (prs.find((p) => p.state === "OPEN") || prs[0]);
  const merged = !!pr && pr.state === "MERGED";
  const cell = (title, value, short, level) => ({ title, value, short, level });
  const cells = [];
  if (merged) cells.push(cell("push", "すべて送信済み", "送信済み", "ok"));
  else if (!tip) cells.push(cell("push", "ブランチがまだない", "まだ", "none"));
  else if (!remote) cells.push(cell("push", "まだ送信していない", "まだ", "none"));
  else {
    const ahead = local ? await count(`origin/${branch}..${branch}`) : 0;
    cells.push(ahead ? cell("push", `${ahead}件がまだ手元だけ`, `${ahead}件が手元だけ`, "ng") : cell("push", "すべて送信済み", "送信済み", "ok"));
  }
  const why = gh.missing ? "gh が入っていない" : "gh で確かめられない";
  if (!prs) cells.push(cell("CI", why, "不明", "none"), cell("PR", why, "不明", "none"));
  else if (!pr) cells.push(cell("CI", "PRを作ると動く", "まだ", "none"), cell("PR", "まだない", "まだない", "none"));
  else {
    const n = countChecks(pr.statusCheckRollup);
    const all = n.ok + n.ng + n.wait;
    cells.push(!all ? cell("CI", "動いていない", "なし", "none") : n.ng ? cell("CI", `${all}件のうち${n.ng}件が失敗`, `${n.ng}件が失敗`, "ng") : n.wait ? cell("CI", `${n.wait}件が実行中`, "実行中", "none") : cell("CI", `${all}件すべて合格`, "合格", "ok"));
    const talk = (pr.comments || []).length + (pr.reviews || []).filter((r) => r.body).length;
    const what = { MERGED: "マージ済み", CLOSED: "閉じた" }[pr.state] || (pr.isDraft ? "下書き" : "レビュー待ち");
    cells.push(cell("PR", `#${pr.number} ${what}${talk && !merged ? `・コメント${talk}件` : ""}`, `#${pr.number} ${what}`, pr.state === "CLOSED" ? "ng" : "ok"));
  }
  if (merged) cells.push(cell("main とのずれ", "なし", "なし", "ok"));
  else if (!tip || !main) cells.push(cell("main とのずれ", "まだ分からない", "不明", "none"));
  else {
    const behind = await count(`${tip}..${main}`);
    cells.push(behind ? cell("main とのずれ", `${behind}件遅れている`, `${behind}件遅れ`, "ng") : cell("main とのずれ", "なし", "なし", "ok"));
  }
  return { id, branch, at: new Date().toISOString(), cells, merged, url: pr && /^https:\/\//.test(pr.url) ? pr.url : null };
}

module.exports = { overview, askDetail, featureDetail, github, progress, readDoc, rewindTargets, weekly, phaseDays, countChecks, settings, log };
