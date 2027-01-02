// 管理画面の動き。サーバー（scripts/lib/panel-server.js）から今の状態を受け取り、8つの画面を描く。
import { h, patch, markdown, inline } from "./dom.js";

const KEY = "ai-dev-key";
const POLL_MS = 2000;
const HUB_MS = 60 * 1000;
const PAGES = [
  ["dashboard", "ダッシュボード", "M4 11l8-7 8 7v9h-5v-6H9v6H4z"],
  ["features", "機能台帳", "M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"],
  ["flow", "フロー", "M3 4h7v5H3zM14 15h7v5h-7zM6.5 9v8.5H14"],
  ["approvals", "承認待ち", "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM8.5 12l2.5 2.5 4.5-5"],
  ["review", "レビュー", "M4 12.5l5 5L20 6.5"],
  ["tests", "テスト結果", "M9 3h6M10 3v6l-5 9a2 2 0 002 3h10a2 2 0 002-3l-5-9V3M7.5 15h9"],
  ["log", "操作ログ", "M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6"],
  ["settings", "設定", "M12 9a3 3 0 100 6 3 3 0 000-6zM12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.2 2.2M16.2 16.2l2.2 2.2M18.4 5.6l-2.2 2.2M7.8 16.2l-2.2 2.2"],
];
const PATHS = {
  ok: "M5 12.5l4.5 4.5L19 7.5", ng: "M12 5v9M12 18.5v.5", none: "M7 12h10", plus: "M12 5v14M5 12h14", pen: "M4 20l1-4L16 5l3 3L8 19z", back: "M9 14L4 9l5-5M4 9h10a6 6 0 010 12h-3", search: "M11 4a7 7 0 100 14 7 7 0 000-14zM16.5 16.5L21 21", up: "M6 15l6-6 6 6", down: "M6 9l6 6 6-6", left: "M15 6l-6 6 6 6", right: "M9 6l6 6-6 6", trash: "M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13", branch: "M6 4v16M18 4v4a4 4 0 01-4 4H6M6 4a1 1 0 100 .01M18 4a1 1 0 100 .01",
  人: "M12 4a4 4 0 100 8 4 4 0 000-8zM4 20c1-4 4-6 8-6s7 2 8 6", AI: "M12 3l2 7 7 2-7 2-2 7-2-7-7-2 7-2z", 機械: PAGES[7][2], 柵: PAGES[3][2],
};
const WHAT = { request: "要望書", requirements: "要件", spec: "仕様", plan: "実装計画", tasks: "タスク分け", implement: "実装", review: "レビュー", acceptance: "受け入れ", ui: "UI設計", features: "機能台帳", rewind: "戻り先", retry: "止まったタスク", step: "足したステップ" };
const DOC_NAMES = { "request.md": "要望書", "requirements.md": "要件", "spec.md": "仕様", "plan.md": "実装計画", "plan-verdict.md": "別のAIの判定", "design-review.md": "別のAIの判定", "tasks.md": "タスク", "review.md": "指摘", "review-checks.md": "機械の確認", "review-verdict.md": "別のAIの判定", "acceptance.md": "受け入れの表", "ui.md": "UI設計", "design.md": "UI設計", "trace.md": "つながり", "amendments.md": "あとからの補足", "pr.md": "PRの説明" };

const S = { data: null, tag: "", page: "approvals", sel: null, hub: {}, hubBusy: {}, ask: null, askTag: "", detail: {}, gate: "", lost: false, toast: null, busy: false, form: {}, doc: null, flow: null, led: {}, log: { who: "すべて", day: "", q: "" }, set: null, test: null, findKind: "すべて", q: "" };
const ic = (d, n = 18, w = 1.8) => h("svg", { class: "i", width: n, height: n, viewBox: "0 0 24 24", "stroke-width": w, "aria-hidden": "true" }, h("path", { d: PATHS[d] || d }));
const btn = (label, onclick, { icon, cls = "", ...more } = {}) => h("button", { type: "button", class: `btn ${cls}`, onclick, ...more }, icon && ic(icon, 17, 2), label);
const chips = (list, value, pick, label) => h("div", { class: "chips inset", role: "group", "aria-label": label }, list.map(([v, t]) => h("button", { type: "button", "aria-pressed": String(v === value), onclick: () => pick(v) }, t)));
const two = (n) => String(n).padStart(2, "0");
const when = (iso) => {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${two(d.getMinutes())}`;
};
const dayOf = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;

// ---- サーバーとのやりとり

// 要求を送る。鍵がなければ入り口の画面に戻す。断られたら、理由を例外で返す。
async function api(path, body) {
  const headers = { "X-Ai-Dev-Key": sessionStorage.getItem(KEY) || "" };
  if (body) headers["Content-Type"] = "application/json";
  const res = await fetch(path, { method: body ? "POST" : "GET", headers, body: body && JSON.stringify(body), cache: "no-store" });
  const json = await res.json();
  if (res.status === 401) {
    sessionStorage.removeItem(KEY);
    S.gate = json.error;
    draw();
  }
  if (!res.ok) throw new Error(json.error || "うまくいきませんでした。");
  return json;
}

// 短い知らせを出す。
function toast(text, bad) {
  S.toast = { text, bad };
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => ((S.toast = null), draw()), bad ? 9000 : 4000);
  draw();
}

// 人の操作を送り、画面を新しくする。送っている間は、二重に押せないようにする。
async function send(path, body, done) {
  if (S.busy) return false;
  S.busy = true;
  draw();
  try {
    await api(path, body);
    if (done) toast(done);
    return true;
  } catch (err) {
    toast(err.message, true);
    return false;
  } finally {
    S.busy = false;
    await refresh();
  }
}

// 今の状態を受け取る。変わっていなければ、何も描き直さない。
async function refresh() {
  if (S.gate || !sessionStorage.getItem(KEY)) return;
  try {
    const r = await api(`/api/state?have=${S.tag}`);
    const back = S.lost;
    S.lost = false;
    if (!r.same) {
      S.tag = r.tag;
      S.data = r.data;
    }
    await load();
    if (!r.same || back) draw();
  } catch {
    if (!S.gate && !S.lost) {
      S.lost = true;
      draw();
    }
  }
}

// 今の画面に要る、くわしい中身を受け取る。
async function load() {
  if (!S.data) return;
  fixSelection();
  const id = S.sel;
  const f = feature(id);
  if (S.page === "approvals") {
    const ask = S.data.asks.find((a) => a.key === id);
    if (ask) {
      const r = await api(`/api/ask?key=${encodeURIComponent(id)}&have=${S.ask && S.ask.key === id ? S.askTag : ""}`);
      if (!r.same && S.sel === id) {
        const fresh = !S.ask || S.ask.n !== r.data.n;
        S.ask = r.data.gone ? null : r.data;
        S.askTag = r.tag;
        if (fresh) S.form = { seen: {}, notes: {} };
        else if (S.ask && S.form.digest !== S.ask.digest && !["acceptance"].includes(S.ask.kind)) S.form.seen = {};
        S.form.digest = S.ask && S.ask.digest;
        draw();
      }
    } else if (S.ask) {
      S.ask = null;
      S.form = { seen: {}, notes: {} };
      draw();
    }
  }
  if (f && (S.page === "review" || S.page === "tests")) {
    const old = S.detail[id];
    // テストのファイルを読み直すので、状態が変わったときか、しばらくたったときだけ確かめる。
    if (old && old.state === S.tag && Date.now() - old.got < 10000) return loadTest();
    const r = await api(`/api/feature?id=${id}&have=${old ? old.tag : ""}`);
    if (!r.same) {
      S.detail[id] = { tag: r.tag, ...r.data };
      draw();
    }
    Object.assign(S.detail[id], { got: Date.now(), state: S.tag });
  }
  await loadTest();
  if (f && (S.page === "approvals" || S.page === "flow")) hub(id);
}

// 画面から動かしたテストの様子を受け取る。
async function loadTest() {
  if (S.page === "tests") {
    const t = await api("/api/test");
    if (JSON.stringify(t.data) !== JSON.stringify(S.test)) {
      S.test = t.data;
      draw();
    }
  }
}

// GitHub の状態を受け取る。時間がかかることがあるので、ほかの表示は待たせない。
async function hub(id, fresh) {
  const old = S.hub[id];
  if (S.hubBusy[id] || (!fresh && old && Date.now() - old.got < HUB_MS)) return;
  S.hubBusy[id] = true;
  if (fresh) draw();
  try {
    const r = await api(`/api/github?id=${id}${fresh ? "&fresh=1" : ""}`);
    S.hub[id] = { ...r.data, got: Date.now() };
  } catch (err) {
    S.hub[id] = { ...(old || { cells: [], branch: "" }), got: Date.now(), error: true };
    if (fresh) toast(err.message, true);
  }
  S.hubBusy[id] = false;
  draw();
}

// ---- 選んでいるもの

const feature = (id) => S.data.features.find((f) => f.id === id);
// 台帳の順に、作った機能とこれから作る機能を並べる。
function allItems() {
  const d = S.data;
  const inLedger = d.ledger.items.map((it) => (it.id ? { ...feature(it.id), item: it } : { id: `new:${it.slug}`, num: "—", name: it.slug, goal: it.goal, item: it, todo: true }));
  const known = new Set(inLedger.map((x) => x.id));
  return [...inLedger, ...d.features.filter((f) => !known.has(f.id))];
}
const ledgerWaits = () => S.data.ledger.exists && !S.data.ledger.approved && !S.data.ledger.errors.length;

// 選んでいる機能がなければ、答えを待っているもの・作業中のものを選ぶ。
function fixSelection() {
  const d = S.data;
  const ok = S.page === "approvals" ? S.sel === "features" ? ledgerWaits() || d.asks.some((a) => a.key === "features") : allItems().some((x) => x.id === S.sel) : !!feature(S.sel);
  if (ok) return;
  const cur = d.features.find((f) => f.current);
  const first = d.asks[0] && d.asks[0].key;
  const any = d.features[d.features.length - 1];
  S.sel = S.page === "approvals" ? first || (cur && cur.id) || (any && any.id) || (ledgerWaits() ? "features" : null) : (feature(first) && first) || (cur && cur.id) || (any && any.id) || null;
}

// 画面を移る。未保存の変更があれば確かめる。
function go(page, id) {
  location.hash = `#/${page}${id ? "/" + id : ""}`;
}
// URL の # から、画面と機能を読む。
function route() {
  const [, page, id] = location.hash.split("/");
  const next = PAGES.some(([p]) => p === page) ? page : "approvals";
  if (S.data && ((S.page === "flow" && S.flow && S.flow.dirty && (next !== "flow" || (id && id !== S.sel))) || (S.page === "settings" && S.set && S.set.dirty && next !== "settings")) && !confirm("保存していない変更があります。捨てて移りますか？")) {
    history.replaceState(null, "", `#/${S.page}${S.page === "flow" ? "/" + S.sel : ""}`);
    return;
  }
  const moved = next !== S.page;
  if (moved || (id && id !== S.sel)) Object.assign(S, { flow: null, ask: null, doc: null, form: { seen: {}, notes: {} } });
  if (moved) S.set = null;
  S.page = next;
  if (id) S.sel = decodeURIComponent(id);
  if (S.data) fixSelection();
  if (moved) window.scrollTo(0, 0);
  draw();
  const on = document.querySelector(".menu [aria-current]");
  if (on) on.parentNode.scrollLeft = on.offsetLeft - 20;
  refresh();
}

// ---- 共通の部品

// 機能の今の状態の札。
function badge(x) {
  if (x.todo) return ["これから", "none"];
  if (x.ask) return [`${WHAT[x.ask.kind]}の${["rewind", "retry", "step"].includes(x.ask.kind) ? "確認" : "承認"}待ち`, "now"];
  if (x.done) return ["完了", ""];
  if (x.status === "paused") return ["中断中", "warn"];
  if (x.stuck && x.stuck.length) return ["止まっている", "warn"];
  if (x.status === "not_started") return ["次を待つ", "none"];
  return x.nowWho === "人" ? ["人の番", "now"] : ["AIが作業中", "ai"];
}
const tagOf = (x) => {
  const [t, c] = badge(x);
  return h("span", { class: `tag ${c}` }, t);
};
const seg = (x) => h("span", { class: "seg", "aria-hidden": "true" }, S.data.groups.map((_, i) => h("i", { class: x.todo ? "" : i < x.group ? "done" : i === x.group ? "now" : "" })));
const where = (x) => (x.todo ? "まだ始めていません" : x.done ? "すべて完了" : `いま：${S.data.groups[x.group]} › ${x.nowTitle}`);
const nameOf = (x) => (x.num === "—" ? x.name : `${x.num} ${x.name}`);
const dot = (level, cls = "") => h("span", { class: `dot ${level} ${cls}` }, ic(level, cls ? 15 : 11, 4));
const top = (title, sub, ...acts) => h("header", { class: "top" }, h("div", null, h("h1", null, title), h("div", { class: "sub" }, sub)), acts);
const head = (title, sub, ...acts) => h("div", { class: "head" }, h("div", null, h("h2", null, title), sub && h("p", { class: "sub" }, sub)), acts);
const none = (t) => h("p", { class: "empty" }, t);
const search = (label, value, oninput) => h("label", { class: "search inset" }, ic("search"), h("input", { type: "search", "aria-label": label, placeholder: label, value, oninput: (e) => oninput(e.target.value) }));
const noFeature = () => h("section", { class: "glass card" }, h("div", { class: "idle" }, h("h2", null, "まだ機能がありません"), h("p", null, "Claude Code で /ai-dev:dev と入れると、最初の機能を始められます。ここに進み具合が出ます。")));
const tabs = (label) => h("div", null, chips(S.data.features.filter((f) => !f.done || f.id === S.sel).map((f) => [f.id, nameOf(f)]), S.sel, (id) => go(S.page, id), label));

// ---- 承認待ち

const QUESTIONS = {
  request: ["この要望で進めてよいですか？", "承認すると、AIが要件をまとめます"],
  spec: ["この要件と仕様で作ってよいですか？", "承認すると、AIが実装計画を作ります"],
  plan: ["この計画で進めてよいですか？", "承認すると、AIがタスク分けに進みます"],
  review: ["レビューの結果を承認しますか？", "承認すると、受け入れの確認に進みます"],
  acceptance: ["できあがりを受け入れますか？", "承認すると、PRの説明ができます。マージは人がします"],
  ui: ["この画面のデザインでよいですか？", "承認すると、仕様や実装がこのデザインに合わせて進みます"],
  features: ["この一覧と順番で作ってよいですか？", "承認すると、上から順に1つずつ始められます"],
  rewind: ["どこからやり直しますか？", "選んだところより後ろの承認は、取り消されます"],
  retry: ["3回続けて失敗しました。続けますか？", "続けると、AIがもう一度やり直します"],
  step: ["このステップは終わりましたか？", "終わったことにすると、AIが先へ進みます"],
};

// 答えを送る。
async function reply(answer, more = {}) {
  const a = S.ask || { key: "features", digest: S.data.ledger.digest };
  const names = { approve: "承認しました", revise: "修正を頼みました", reject: "差し戻しました", pause: "一時中断にしました", continue: "続けるように伝えました", done: "終わったことにしました" };
  const ok = await send("/api/answer", { key: a.key, n: a.n, digest: a.digest, answer, comment: S.form.why || "", confirmed: Object.keys(S.form.seen || {}).filter((k) => S.form.seen[k]), to: S.form.to, ...more }, names[answer] || "戻り先を伝えました");
  if (ok) {
    S.form = { seen: {}, notes: {} };
    S.doc = null;
    draw();
  }
}

// 左の機能台帳。
function ledgerPane() {
  const wait = S.data.asks.find((a) => a.key === "features");
  return h("section", { class: "led glass", "aria-label": "機能台帳" },
    h("div", { class: "head" }, h("div", null, h("h2", null, "機能台帳")), h("a", { class: "link", href: "#/features" }, "開く")),
    (wait || ledgerWaits()) && h("button", { type: "button", key: "features", "aria-pressed": String(S.sel === "features"), onclick: () => go("approvals", "features") }, h("span", null, h("b", null, "一覧と順番"), h("span", { class: "tag now" }, "承認待ち"))),
    allItems().map((x) => h("button", { type: "button", key: x.id, "aria-pressed": String(x.id === S.sel), onclick: () => go("approvals", x.id) }, h("span", null, h("small", { class: "sub num" }, x.num), h("b", null, x.name), tagOf(x)), x.goal && h("span", { class: "goal", title: x.goal }, x.goal), seg(x))),
    !allItems().length && none("まだ機能がありません"),
    h("p", { class: "sub small", css: { margin: "auto 0 0", padding: "10px 8px 0" } }, "線は左から、", S.data.groups.join("・")),
  );
}

// 選んだ機能が、フローのどこにいるか。
function flowStrip(x) {
  const open = S.form.group ?? (x.done ? 5 : x.group);
  const steps = x.steps.filter((s) => s.group === open);
  const g = S.hub[x.id];
  return h("section", { class: "glass card", "aria-label": "フロー" },
    h("div", { class: "head", css: { "margin-bottom": "4px" } }, h("div", null, h("h2", null, nameOf(x), " ", h("span", { css: { "font-size": "14px", color: "#1767be" } }, where(x))), x.goal && h("p", { class: "sub" }, x.goal)), h("a", { class: "link", href: `#/flow/${x.id}` }, "フローの画面へ")),
    h("div", { class: "phases" }, S.data.groups.map((t, i) => h("button", { type: "button", class: i < x.group ? "done" : i === x.group ? "now" : "", "aria-pressed": String(i === open), onclick: () => ((S.form.group = i), draw()) }, h("b", null, t), h("small", null, i < x.group ? "完了" : i === x.group ? "いまここ" : "これから")))),
    h("div", { class: "steps" }, steps.map((s, i) => h("span", null, h("span", { class: `pill ${s.kind} ${s.state}` }, s.title, s.state === "now" && !x.done ? "（いまここ）" : s.state === "skip" ? "（省いた）" : ""), i < steps.length - 1 && h("svg", { class: "i", width: 24, height: 14, viewBox: "0 0 24 14", "stroke-width": 2, css: { color: "#6b8fb8" }, "aria-hidden": "true" }, h("path", { d: "M3 7h17M15 3l5 4-5 4" }))))),
    h("div", { class: "ghs", role: "group", "aria-label": "GitHub の状態" }, h("b", null, "GitHub"), g ? g.cells.map((c) => h("span", { title: c.value }, dot(c.level), h("span", { class: "sub" }, c.title), h("b", null, c.short))) : h("span", { class: "sub" }, "確かめています…"), g && g.url && h("a", { class: "link", css: { "min-height": "24px" }, href: g.url, target: "_blank", rel: "noopener noreferrer" }, "PRを開く")));
}

// 文書を切り替えて読む所。
function docs(a) {
  if (!a.docs.length && !a.mock) return null;
  const list = [...(a.mock ? [["mock", "画面のモック"]] : []), ...a.docs.map((d) => [d.name, DOC_NAMES[d.name] || d.name])];
  const first = a.kind === "spec" ? "spec.md" : list[0][0];
  const now = list.some(([v]) => v === S.doc) ? S.doc : list.some(([v]) => v === first) ? first : list[0][0];
  const doc = a.docs.find((d) => d.name === now);
  if (now === "mock" && (!S.form.mock || S.form.mockFor !== a.digest)) {
    S.form.mockFor = a.digest;
    api("/api/mock", { id: a.key }).then((r) => ((S.form.mock = r.url), draw()), (err) => toast(err.message, true));
  }
  return h("div", null, h("div", { css: { "margin-bottom": "10px", display: "flex" } }, chips(list, now, (v) => ((S.doc = v), draw()), "読む文書")), now === "mock" ? S.form.mock && h("iframe", { class: "mock", title: "画面のモック", sandbox: "allow-scripts", src: S.form.mock }) : h("div", { class: "doc", key: now, tabindex: "0", role: "region", "aria-label": DOC_NAMES[now] || now }, markdown(doc.text)));
}

// 受け入れの項目1つ。合格・不合格を記録する。
function checkItem(a, x) {
  const note = S.form.notes[x.id] ?? "";
  const set = (result, reason) => send("/api/verify", { key: a.key, item: x.id, result, reason }).then((ok) => ok && (delete S.form.notes[x.id], draw()));
  return h("div", { class: "li", key: x.id }, h("span", { class: "a num" }, x.id), h("span", { class: "b" }, h("b", null, inline(x.text)), x.sub && h("span", { class: "sub", css: { display: "block" } }, inline(x.sub)), x.result === "fail" && x.note && h("span", { css: { display: "block" } }, `違うところ：${x.note}`)),
    h("button", { type: "button", class: "tog", "aria-pressed": String(x.result === "pass"), "aria-label": `${x.id} を合格にする`, disabled: S.busy, onclick: () => set("pass") }, "合格"),
    h("button", { type: "button", class: "tog ng", "aria-pressed": String(x.result === "fail"), "aria-label": `${x.id} を不合格にする`, disabled: S.busy, onclick: () => ((S.form.notes[x.id] = note || x.note || " "), draw()) }, "不合格"),
    x.id in S.form.notes && h("div", { css: { flex: "1 1 100%", display: "flex", gap: "8px", "align-items": "center" } }, h("input", { class: "in", css: { margin: "0" }, "aria-label": `${x.id} の違うところ`, placeholder: "何が違いましたか？", value: note.trimStart(), oninput: (e) => ((S.form.notes[x.id] = e.target.value), draw()) }), btn("記録", () => set("fail", note), { disabled: S.busy || !note.trim() })));
}

// 承認のカード。
function askCard(a) {
  const [q, next] = QUESTIONS[a.kind] || [`${WHAT[a.kind]}を承認しますか？`, ""];
  const left = a.points.filter((p) => !S.form.seen[p.key]).length;
  const open = a.items.filter((x) => x.result !== "pass").length;
  const edit = (k) => ((S.form.mode = k), draw());
  const reasons = { revise: ["どこを直しますか？", "修正を頼む"], reject: ["差し戻す理由", "差し戻す"], "revise-step": ["何が足りませんか？", "AIに伝える"] };
  const why = h("label", { class: "field" }, (reasons[S.form.mode] || ["AIに伝えること（なくてもよい）"])[0], h("textarea", { rows: 3, maxlength: 2000, value: S.form.why || "", oninput: (e) => ((S.form.why = e.target.value), draw()) }));
  const toPick = h("div", null, h("b", { class: "sub" }, "どこまで戻しますか？"), h("div", { css: { display: "flex", "flex-wrap": "wrap", gap: "8px", "margin-top": "6px" } }, a.rewind.map((t) => h("button", { type: "button", class: "tog", "aria-pressed": String(S.form.to === t.v), onclick: () => ((S.form.to = t.v), draw()) }, t.t))));
  const needTo = a.rewind.length && (a.kind === "rewind" || S.form.mode === "reject");
  // レビューと受け入れでは、AI はコードを直せない。「修正」を選んで二度手間にならないように、違いを先に見せる。
  const tip = ["review", "acceptance"].includes(a.kind) && h("p", { class: "sub", css: { "margin-top": "4px" } }, "コードや画面を直してほしいときは「差し戻し」を選びます。「修正」で直せるのは、この工程の文書だけです。");
  let acts;
  if (a.kind === "rewind") acts = h("div", null, toPick, why, h("div", { class: "acts", css: { "margin-top": "10px" } }, btn("ここからやり直す", () => reply("rewind"), { cls: "blue big", disabled: S.busy || !S.form.to })));
  else if (a.kind === "retry") acts = h("div", null, why, h("div", { class: "acts", css: { "margin-top": "10px" } }, btn("続ける", () => reply("continue"), { cls: "blue big", disabled: S.busy }), btn("一時中断", () => reply("pause"), { cls: "big", disabled: S.busy })));
  else if (S.form.mode) {
    const step = S.form.mode === "revise-step";
    acts = h("div", null, needTo ? toPick : null, why, S.form.mode === "revise" && tip, h("div", { class: "acts", css: { "margin-top": "10px" } }, btn(reasons[S.form.mode][1], () => reply(step ? "revise" : S.form.mode), { cls: "blue", disabled: S.busy || !(S.form.why || "").trim() || (needTo && !S.form.to) }), btn("やめる", () => edit(null))));
  } else if (a.kind === "step") acts = h("div", { class: "acts" }, btn("終わった", () => reply("done"), { cls: "blue big", disabled: S.busy }), btn("まだ（伝える）", () => edit("revise-step"), { cls: "big", icon: "pen", disabled: S.busy }));
  else {
    const stop = !!a.blocker || left > 0;
    acts = h("div", null, h("div", { class: "acts" }, btn("承認", () => reply("approve"), { cls: "blue big", disabled: S.busy || stop }), a.n && btn("修正", () => edit("revise"), { cls: "big", icon: "pen", disabled: S.busy }), a.n && btn("差し戻し", () => edit("reject"), { cls: "big", icon: "back", disabled: S.busy }), a.n && btn("一時中断", () => reply("pause"), { cls: "big", disabled: S.busy })),
      h("p", { class: "sub", css: { "margin-top": "8px" } }, left ? `あと${left}つ確かめると、承認できます` : a.items.length && open ? `あと${open}つ「合格」にすると、承認できます` : a.blocker ? "上の問題がなくなると、承認できます" : next), tip);
  }
  return h("section", { class: "askbox glass", "aria-label": "承認", key: a.key + a.n },
    h("div", { class: "head", css: { margin: "0" } }, h("h2", null, q), a.points.length > 0 && h("span", { class: "tag warn wrap" }, `高リスク：${a.risk.reasons.join("、")}`)),
    a.note && h("div", { class: "note inset" }, a.note),
    a.kind === "retry" && h("p", null, `止まっているタスク：${a.target}`),
    a.step && h("p", null, h("b", null, a.step.title), a.step.kind === "approve" ? "（人の承認）" : "（人の作業）"),
    a.changed && h("div", { class: "warnbox" }, "お願いのあとに、文書が変わりました。今の中身を読んでから答えてください。"),
    a.blocker && !(a.items.length && open) && h("div", { class: "warnbox" }, a.blocker),
    a.points.length > 0 && h("div", null, h("h3", { css: { "font-size": "14px" } }, "高リスクなので、4つとも確かめてください"), a.points.map((p) => h("div", { class: "li" }, h("span", { class: "a" }, p.label), h("span", { class: "b" }, p.text || "（AIの説明がありません。文書で確かめてください）"), h("button", { type: "button", class: "tog", "aria-pressed": String(!!S.form.seen[p.key]), "aria-label": `${p.label}を確かめた`, onclick: () => ((S.form.seen[p.key] = !S.form.seen[p.key]), draw()) }, S.form.seen[p.key] ? "確かめた" : "確かめる")))),
    a.items.length > 0 && h("div", null, h("h3", { css: { "font-size": "14px" } }, "触って確かめる項目"), a.items.map((x) => checkItem(a, x))),
    a.kind === "features" && ledgerTable(S.data.ledger.items),
    docs(a), h("div", { css: { "margin-top": "auto" } }, acts));
}

// 台帳の一覧（読むだけ）。
const ledgerTable = (items) => h("div", { class: "scroll" }, h("table", { class: "t" }, h("thead", null, h("tr", null, ["順番", "名前", "できるようになること", "先に要る機能"].map((t) => h("th", null, t)))), h("tbody", null, items.map((x, i) => h("tr", null, h("td", { class: "num" }, i + 1), h("td", null, h("b", null, x.slug)), h("td", null, x.goal), h("td", null, x.deps.join("、") || "なし"))))));

// 答えることがないとき。
function idle(x) {
  const next = S.data.asks.find((a) => a.key !== S.sel);
  const nf = next && feature(next.key);
  const t = x.todo ? ["この機能は、まだ始まっていません", x.item.deps.some((d) => !(S.data.ledger.items.find((i) => i.slug === d) || {}).id || !feature(S.data.ledger.items.find((i) => i.slug === d).id).done) ? `先に要る機能：${x.item.deps.join("、")}` : "Claude Code で /ai-dev:dev と入れると始められます。"]
    : x.done ? ["この機能は完了しています", "上のフェーズを押すと、通った流れを見られます。"]
    : x.status === "paused" ? ["一時中断しています", `続けるときは、Claude Code で /ai-dev:dev と入れます。${x.note && x.note.next.length ? `次にやること：${x.note.next.join("、")}` : ""}`]
    : (x.steps.find((s) => s.state === "now") || {}).id === "b3" ? ["画面の案を決めているところです", "どの案にするかと直したい所は、Claude Code の画面で聞かれます。決まったモックの承認は、ここに出ます。"]
    : ["いまは、答えることはありません", x.nowWho === "人" ? `次は人の番です（${x.nowTitle}）。Claude Code の画面を見てください。` : `次は「${x.nowTitle}」です。${x.tasks.all ? `タスクは ${x.tasks.done}/${x.tasks.all} 完了。` : ""}承認が要るところまで進むと、ここに出ます。`];
  return h("section", { class: "askbox glass", "aria-label": "承認", key: "idle" }, h("div", { class: "idle" }, h("h2", null, t[0]), h("p", null, t[1]), next && btn(`次の承認待ちへ：${nf ? nf.name : "機能台帳"}`, () => go("approvals", next.key), { cls: "blue", icon: PAGES[3][2] })));
}

function approvals() {
  const x = allItems().find((i) => i.id === S.sel);
  const asked = S.data.asks.find((a) => a.key === S.sel);
  const list = S.sel === "features" && !asked ? { key: "features", n: null, kind: "features", digest: S.data.ledger.digest, points: [], items: [], docs: [], rewind: [], blocker: S.data.ledger.items.length ? null : "台帳に、まだ機能がありません。" } : null;
  return [top("承認待ち", "どの機能の、どこまで進んだかを見ながら答えます"),
    h("div", { class: "row" }, ledgerPane(), h("div", { class: "col", css: { flex: "999 1 480px" } }, x && !x.todo && flowStrip(x), asked ? (S.ask && S.ask.key === S.sel ? askCard(S.ask) : h("section", { class: "askbox glass", key: "wait" }, none("読み込んでいます…"))) : list ? askCard(list) : x ? idle(x) : noFeature()))];
}

// ---- フロー

const G = { l: 30, cw: 180, w: 146, h: 50, rh: 92 };
// ステップの図を描く。pick があれば押せる。
function diagram(steps, { sel, phase = -1, pick, done }) {
  const pos = {};
  const cnt = {};
  for (const s of steps) {
    const c = (cnt[s.group] = (cnt[s.group] ?? -1) + 1);
    pos[s.id] = { c, r: s.group, x: G.l + c * G.cw, y: s.group * G.rh + (G.rh - G.h) / 2 };
  }
  const now = done ? steps.length : steps.findIndex((s) => s.state === "now");
  const round = (pts) => {
    let d = `M${pts[0]}`;
    for (let i = 1; i < pts.length; i++) {
      const [o, p, q] = [pts[i - 1], pts[i], pts[i + 1]];
      if (!q) return d + `L${p}`;
      const a = Math.hypot(p[0] - o[0], p[1] - o[1]);
      const b = Math.hypot(q[0] - p[0], q[1] - p[1]);
      const k = Math.min(7, a / 2, b / 2);
      if (k) d += `L${p[0] - ((p[0] - o[0]) / a) * k} ${p[1] - ((p[1] - o[1]) / a) * k}Q${p} ${p[0] + ((q[0] - p[0]) / b) * k} ${p[1] + ((q[1] - p[1]) / b) * k}`;
    }
    return d;
  };
  const lines = [[], []];
  const labels = [];
  const put = (pts, down, ok) => {
    const [x, y] = pts[pts.length - 1];
    lines[ok ? 0 : 1].push(round(pts) + (down ? `M${x - 5} ${y - 6}L${x} ${y}L${x + 5} ${y - 6}` : `M${x - 6} ${y - 5}L${x} ${y}L${x - 6} ${y + 5}`));
  };
  const say = (x, y, t) => labels.push(h("span", { class: "lab", css: { left: `${x}px`, top: `${y}px` } }, t));
  steps.forEach((s, i) => {
    const a = pos[s.id];
    const my = a.y + G.h / 2;
    const rx = a.x + G.w;
    const ok = i < now;
    const m = steps[i + 1];
    const b = m && pos[m.id];
    if (b && b.r === a.r) {
      put([[rx, my], [b.x - 2, my]], false, ok);
      if (s.skip || s.back) say((rx + b.x) / 2, my - 11, "はい");
    } else if (b) {
      const gy = b.y - 21;
      const tx = b.x + G.w / 2;
      put([[rx, my], [rx + 13, my], [rx + 13, gy], [tx, gy], [tx, b.y - 2]], true, ok);
    }
    const k = pos[s.skip];
    if (k) {
      const sx = a.x + G.w / 2;
      const ex = k.x + G.w / 2;
      put([[sx, a.y], [sx, a.y - 11], [ex, a.y - 11], [ex, k.y - 2]], true, ok);
      say(sx + 26, a.y - 11, "いいえ");
    }
    const q = pos[s.back];
    if (q) {
      const sx = a.x + G.w / 2;
      const y = a.y + G.h + 9;
      put([[sx, a.y + G.h], [sx, y], [q.x - 15, y], [q.x - 15, q.y + G.h / 2], [q.x - 2, q.y + G.h / 2]], false, false);
      say(sx - 74, y, "いいえ・実装へ戻る");
    }
  });
  const shape = (k) => (k === "branch" ? `M14 1H${G.w - 14}L${G.w - 1} ${G.h / 2}L${G.w - 14} ${G.h - 1}H14L1 ${G.h / 2}Z` : k === "approve" ? `M25 1H${G.w - 25}A24 24 0 0 1 ${G.w - 25} ${G.h - 1}H25A24 24 0 0 1 25 1Z` : `M11 1H${G.w - 11}Q${G.w - 1} 1 ${G.w - 1} 11V${G.h - 11}Q${G.w - 1} ${G.h - 1} ${G.w - 11} ${G.h - 1}H11Q1 ${G.h - 1} 1 ${G.h - 11}V11Q1 1 11 1Z`);
  const fill = { done: ["#d3e7fa", "#8dbce8"], now: ["#1767be", "#1767be"], todo: ["#f8fbfe", "#b4c9df"], skip: ["#eef4fa", "#b4c9df"] };
  const words = { done: "・済", now: done ? "" : "・いまここ", todo: "", skip: "・省いた" };
  const width = G.l + (Math.max(...Object.values(cnt)) + 1) * G.cw;
  const groupNow = now < 0 || done ? -1 : steps[now].group;
  return h("div", { class: "flow inset", css: { flex: "1" }, tabindex: "0", role: "group", "aria-label": "フローの図" }, h("div", { class: "canvas", css: { width: `${width}px`, "min-width": "100%", height: `${6 * G.rh}px` } },
    S.data.groups.map((_, i) => h("div", { class: `lane ${i === groupNow ? "now" : ""}`, css: { top: `${i * G.rh}px`, height: `${G.rh}px` } })),
    h("svg", { class: "i", width, height: 6 * G.rh, "stroke-width": 1.8, css: { position: "absolute", left: "0", top: "0" }, "aria-hidden": "true" }, h("path", { d: lines[1].join("") || "M0 0", stroke: "#8aa5c4" }), h("path", { d: lines[0].join("") || "M0 0", stroke: "#1f78d1" })),
    labels,
    steps.map((s) => {
      const p = pos[s.id];
      const on = sel === s.id;
      return h(pick ? "button" : "div", { key: s.id, type: pick ? "button" : null, class: `node ${s.state} ${phase >= 0 && phase !== s.group ? "dim" : ""}`, css: { left: `${p.x}px`, top: `${p.y}px` }, title: s.title, "aria-pressed": pick ? String(on) : null, onclick: pick && (() => pick(s.id)) },
        h("svg", { width: G.w, height: G.h, "aria-hidden": "true" }, h("path", { d: shape(s.kind), fill: fill[s.state][0], stroke: on ? "#0e4f9c" : fill[s.state][1], "stroke-width": on ? 2.5 : s.kind === "approve" ? 2 : 1.2, "stroke-dasharray": s.state === "skip" ? "4 3" : null })),
        h("small", null, s.who, s.extra ? "・足した" : "", words[s.state]), h("span", null, s.title));
    })));
}

// 左のフェーズの列と、図。
function flowChart(x, steps, opt) {
  return h("div", { class: "fwrap" }, h("div", { class: "fp" }, S.data.groups.map((t, i) => {
    const own = steps.filter((s) => s.group === i);
    const fin = own.filter((s) => x.done || ["done", "skip"].includes(s.state)).length;
    return h("button", { type: "button", class: i < x.group ? "done" : i === x.group ? "now" : "", "aria-pressed": String(opt.phase === i), onclick: () => opt.setPhase(opt.phase === i ? -1 : i) }, h("b", null, t), h("small", null, `${i < x.group ? "完了" : i === x.group ? "進行中" : "これから"} ${fin}/${own.length}`));
  })), diagram(steps, { ...opt, done: x.done }));
}

// 編集中の並びを作る（もとからのステップに、足したステップをはさむ）。
function flowDraft(x) {
  if (!S.flow || S.flow.id !== x.id) S.flow = { id: x.id, base: x.flow, list: x.flow, sel: x.steps.find((s) => s.state === "now").id, phase: -1, dirty: false, forNew: false };
  if (!S.flow.dirty) S.flow.base = S.flow.list = x.flow;
  const steps = x.steps.filter((s) => !s.extra);
  const states = Object.fromEntries(x.steps.map((s) => [s.id, s.state]));
  return steps.flatMap((b) => [b, ...S.flow.list.filter((e) => e.after === b.id).map((e) => ({ ...e, extra: true, group: b.group, state: states[e.id] || "todo" }))]);
}

// 並びを変えて、足したステップの「どこの後ろか」を付け直す。
function keepFlow(steps, sel) {
  let after = null;
  const list = [];
  for (const s of steps) {
    if (!s.extra) after = s.id;
    else list.push({ id: s.id, after, title: s.title, kind: s.kind, who: s.who });
  }
  Object.assign(S.flow, { list, sel: sel || S.flow.sel, dirty: JSON.stringify(list) !== JSON.stringify(S.flow.base) });
  draw();
}

function flowPage() {
  const x = feature(S.sel);
  if (!x) return [top("フロー", "機能ごとの流れを見て、ステップを足します"), noFeature()];
  const steps = flowDraft(x);
  const F = S.flow;
  const at = Math.max(0, steps.findIndex((s) => s.id === F.sel));
  const cur = steps[at];
  const now = steps.findIndex((s) => s.state === "now");
  const end = steps.findIndex((s) => s.id === "f2");
  // ステップを i 番目の後ろに置けるか（もう過ぎた所と、受け入れの承認より後ろには置けない）。
  const fits = (i) => !x.done && i >= 0 && i < end && i >= now;
  const add = (kind) => {
    const id = `x${Math.max(0, ...F.list.map((e) => Number(e.id.slice(1)))) + 1}`;
    const next = [...steps];
    next.splice(at + 1, 0, { id, extra: true, kind, who: kind === "approve" ? "人" : "AI", title: kind === "approve" ? "人の承認" : "新しい作業" });
    keepFlow(next, id);
  };
  const change = (more) => keepFlow(steps.map((s, i) => (i === at ? { ...s, ...more } : s)));
  const move = (d) => {
    const next = [...steps];
    next.splice(at, 1);
    next.splice(at + d, 0, cur);
    keepFlow(next);
  };
  const editable = cur.extra && cur.state !== "done" && !x.done;
  const g = S.hub[x.id];
  const finished = steps.filter((s) => x.done || ["done", "skip"].includes(s.state)).length;
  const save = async () => {
    if (await send("/api/flow", { id: x.id, base: F.base, flow: F.list, forNew: F.forNew }, "フローを保存しました")) {
      S.flow = null;
      draw();
    }
  };
  return [top("フロー", "機能ごとの流れを見て、ステップを足します", F.dirty && btn("元に戻す", () => ((S.flow = null), draw()), { icon: "back" }), btn("保存", save, { icon: "ok", cls: "blue", disabled: S.busy || !F.dirty })),
    tabs("機能"),
    h("section", { class: "glass card", "aria-label": "GitHub の状態" }, h("div", { class: "head" }, h("div", { css: { display: "flex", "flex-wrap": "wrap", gap: "4px 14px", "align-items": "center" } }, h("h2", null, "GitHub"), g && h("span", { css: { display: "flex", gap: "5px", color: "#1767be", "font-weight": "700" } }, ic("branch", 16, 2), g.branch), g && g.url && h("a", { class: "link", css: { "min-height": "24px" }, href: g.url, target: "_blank", rel: "noopener noreferrer" }, "PRを開く")), h("button", { type: "button", class: "link", disabled: S.hubBusy[x.id], onclick: () => hub(x.id, true) }, S.hubBusy[x.id] ? "確かめています…" : g ? `${when(g.at || g.got)} に確認・更新` : "更新")),
      h("div", { class: "ghc" }, g ? g.cells.map((c) => h("div", null, dot(c.level, "big"), h("div", null, h("small", null, c.title), h("b", null, c.value)))) : h("span", { class: "sub" }, "確かめています…"))),
    h("div", { class: "row" },
      h("section", { class: "glass card", css: { flex: "999 1 560px" } }, head(`${nameOf(x)} のフロー`, x.goal, !x.done && btn("作業を足す", () => add("step"), { icon: "plus", disabled: !fits(at) }), !x.done && btn("承認を足す", () => add("approve"), { icon: "plus", disabled: !fits(at) })),
        flowChart(x, steps, { sel: cur.id, phase: F.phase, setPhase: (p) => ((F.phase = p), draw()), pick: (id) => ((F.sel = id), draw()) }),
        h("p", { class: "sub", css: { "margin-top": "10px" } }, "角丸＝承認、六角＝分岐。足す場所は、先にステップを押して選びます。もとからあるステップは、順番を守るための決まりなので変えられません。")),
      h("div", { class: "col", css: { flex: "1 1 250px" } },
        h("section", { class: "glass card" }, h("h2", null, x.done ? "この機能は完了しています" : `いま：${x.nowTitle}`), h("p", { class: "sub" }, `${steps.length}ステップのうち ${finished}が済み`), h("div", { class: "hb", css: { display: "block" } }, h("div", { class: "track" }, h("i", { css: { width: `${(finished / steps.length) * 100}%`, background: "#1767be" } })))),
        h("section", { class: "glass card", key: cur.id }, h("h2", null, "選んだステップ"),
          cur.extra ? h("div", { css: { "margin-top": "12px" } },
            h("label", { class: "field" }, "名前", h("input", { maxlength: 40, value: cur.title, disabled: !editable, oninput: (e) => change({ title: e.target.value }) })),
            cur.kind === "step" && h("div", { class: "field" }, "担当", h("div", { css: { "margin-top": "6px" } }, chips([["AI", "AI"], ["人", "人"]], cur.who, (w) => editable && change({ who: w }), "担当"))),
            h("p", { class: "sub", css: { "margin-top": "12px" } }, cur.state === "done" ? "このステップは終わっています。" : cur.who === "人" ? "ここまで来ると、承認待ちの画面に出ます。答えるまで、AIは先へ進めません。" : "AIは、名前に書いた作業を終えるまで、先へ進めません。READMEなどの文書を書く作業は、実装の中に置いてください。コードを変える作業は、要望書に書いてください。"),
            editable && h("div", { class: "acts", css: { "margin-top": "14px" } }, btn("前へ", () => move(-1), { icon: "left", disabled: !fits(at - 2) }), btn("後へ", () => move(1), { icon: "right", disabled: !fits(at + 1) }), btn("削除", () => keepFlow(steps.filter((s) => s !== cur), steps[at - 1].id), { icon: "trash", cls: "red" })))
          : h("div", { css: { "margin-top": "8px" } }, h("p", { css: { "font-weight": "700", "font-size": "16px" } }, cur.title), h("p", { class: "sub" }, `${S.data.groups[cur.group]}・${{ step: "作業", approve: "承認", branch: "分岐" }[cur.kind]}・${cur.who}が行う`), h("p", { class: "sub", css: { "margin-top": "8px" } }, fits(at) ? "このステップの後ろに、作業や承認を足せます。" : "この後ろには足せません。"))),
        !x.done && F.dirty && h("label", { class: "glass card", css: { display: "flex", gap: "10px", "align-items": "center" } }, h("input", { type: "checkbox", css: { width: "20px", height: "20px" }, checked: F.forNew, onchange: (e) => ((F.forNew = e.target.checked), draw()) }), h("span", null, "これから作る機能にも、同じステップを入れる"))))];
}

// ---- ダッシュボード

// 折れ線のグラフ。points は [見出し, 数]。
function lineChart(points, unit) {
  const W = 320;
  const H = 130;
  const max = Math.max(1, ...points.map((p) => p[1]));
  const xy = points.map(([, v], i) => [points.length === 1 ? W / 2 : (i / (points.length - 1)) * (W - 20) + 10, H - 24 - (v / max) * (H - 50)]);
  const last = points.length - 1;
  return h("svg", { class: "line", viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": points.map(([t, v]) => `${t}: ${v}${unit}`).join("、") },
    h("path", { d: `M${xy.map((p) => p.join(" ")).join("L")}L${xy[last][0]} ${H - 24}L${xy[0][0]} ${H - 24}Z`, fill: "#a9cff2", opacity: ".4" }),
    h("path", { d: `M10 ${H - 24}H${W - 10}`, stroke: "#b6cbe3" }), h("path", { d: `M${xy.map((p) => p.join(" ")).join("L")}`, fill: "none", stroke: "#1f78d1", "stroke-width": 2, "stroke-linejoin": "round" }),
    points.map(([t, v], i) => h("g", null, h("title", null, `${t}: ${v}${unit}`), h("circle", { cx: xy[i][0], cy: xy[i][1], r: 12, fill: "transparent" }), h("circle", { cx: xy[i][0], cy: xy[i][1], r: i === last ? 4 : 2.5, fill: "#1f78d1", stroke: "#fff", "stroke-width": i === last ? 2 : 0 }), (points.length < 9 || i === 0 || i === last) && h("text", { x: xy[i][0], y: H - 6, "font-size": 10, fill: "#40608f", "text-anchor": i === last && last ? "end" : i ? "middle" : last ? "start" : "middle" }, t))),
    h("text", { x: xy[last][0], y: xy[last][1] - 10, "font-size": 12, "font-weight": 700, fill: "#17396b", "text-anchor": last ? "end" : "middle" }, `${points[last][1]}${unit}`));
}

// 基準の線がある横棒。
const hbar = (label, v, max, text, { hi, mark } = {}) => h("div", { class: "hb" }, h("span", { css: { "font-weight": hi ? "700" : "500" } }, label), h("span", { class: "track" }, h("i", { css: { width: `${Math.min(100, (v / max) * 100)}%`, background: hi ? "#1f78d1" : "#8dbce8" } }), mark !== undefined && h("u", { css: { left: `${(mark / max) * 100}%` } })), h("b", { class: "num" }, text));

// かかった時間の書き方。1日より短いときは、時間か分で出す。
const span = (days) => (days >= 1 ? `${Math.round(days * 10) / 10}日` : days * 24 >= 1 ? `${Math.round(days * 24)}時間` : `${Math.max(1, Math.round(days * 1440))}分`);

function dashboard() {
  const d = S.data;
  const active = d.features.filter((f) => !f.done);
  const all = allItems();
  const q = S.q.trim().toLowerCase();
  const shown = q ? all.filter((x) => `${x.num} ${x.name} ${x.goal}`.toLowerCase().includes(q)) : active;
  const days = d.phaseDays;
  const most = Math.max(0, ...days.map((x) => x.days || 0));
  const x = feature(S.sel);
  const kpi = (icon, t, v, unit, sub) => h("div", null, h("span", { class: "ic" }, ic(icon, 22)), h("div", null, h("span", { class: "sub" }, t), h("strong", { class: "num" }, v, h("small", null, unit)), h("span", { class: "sub" }, sub)));
  return [top("ダッシュボード", "どの機能の、どこをやっているか", search("機能を検索", S.q, (v) => ((S.q = v), draw())), btn(d.asks.length ? `承認待ち ${d.asks.length}件へ` : "承認待ちへ", () => go("approvals"), { cls: d.asks.length ? "blue" : "", icon: PAGES[3][2] })),
    h("section", { class: "glass card kpi" },
      kpi(PAGES[1][2], "進行中の機能", active.length, "件", d.asks.length ? `${d.asks.length}件があなたの承認待ち` : "承認待ちはありません"),
      kpi(PAGES[5][2], "テスト", d.tests ? d.tests.total : "–", d.tests ? "件" : "", d.tests ? (d.tests.failed ? `${d.tests.failed}件が失敗` : "すべて合格") : "まだ数えた記録がありません"),
      kpi(PAGES[4][2], "カバレッジ", d.coverage ?? "–", d.coverage === null ? "" : "%", d.coverage === null ? "まだ測った記録がありません" : `基準は${d.settings.coverage_min}%`)),
    h("div", { class: "grid3" },
      h("section", { class: "glass card" }, h("h2", null, "完了した機能の合計"), h("p", { class: "sub" }, `${all.length}件のうち${all.filter((i) => i.done).length}件が完了`), lineChart(d.weekly.map((w) => [w.week, w.total]), "件")),
      h("section", { class: "glass card" }, h("h2", null, "フェーズごとの平均時間"), most ? [h("p", { class: "sub" }, `${days.find((i) => i.days === most).name}がいちばん長い`), h("div", { class: "bars" }, days.map((i) => h("div", { title: `${i.name}: ${i.days === null ? "記録なし" : span(i.days)}` }, i.days === null ? "–" : span(i.days), h("i", { class: i.days === most ? "hi" : "", css: { height: `${((i.days || 0) / most) * 110}px` } })))), h("div", { class: "labs" }, days.map((i) => h("span", null, i.name)))] : none("工程が1つ終わると、ここに出ます")),
      h("section", { class: "glass card" }, h("h2", null, q ? "検索の結果" : "進行中の機能はどこ？"), shown.length ? shown.slice(0, 8).map((f) => h("div", { class: "where", key: f.id }, h("div", null, h("b", null, f.name), " ", h("span", { class: "sub" }, where(f).replace("いま：", "")), seg(f)), btn(f.ask ? "承認へ" : "見る", () => (f.ask || f.todo ? go("approvals", f.id) : go("flow", f.id)), { cls: f.ask ? "blue" : "", "aria-label": `${f.name}の${f.ask ? "承認へ" : "フローを見る"}` }))) : none(q ? "見つかりませんでした" : "進行中の機能はありません"))),
    x ? h("section", { class: "glass card" }, head(`${nameOf(x)} のフロー`, x.goal, btn("フローの画面へ", () => go("flow", x.id), { icon: PAGES[2][2] })), flowChart(x, x.steps, { phase: S.form.phase ?? -1, setPhase: (p) => ((S.form.phase = p), draw()) })) : noFeature()];
}

// ---- 機能台帳

function featuresPage() {
  const d = S.data;
  const L = S.led;
  const all = allItems();
  const kinds = { all: () => true, now: (x) => !x.todo && !x.done, todo: (x) => x.todo, done: (x) => x.done };
  const kind = L.kind || "all";
  const count = (k) => all.filter(kinds[k]).length;
  const items = d.ledger.items.map(({ slug, goal, deps }) => ({ slug, goal, deps }));
  const save = (next, text) => send("/api/ledger", { digest: d.ledger.digest, items: next }, text);
  const swap = (i, j) => {
    const next = [...items];
    [next[i], next[j]] = [next[j], next[i]];
    return next;
  };
  // 動かしても、先に要る機能より前に出ないときだけ、動かせる。
  const canSwap = (i, j) => j >= 0 && j < items.length && !d.ledger.items[j].id && swap(i, j).every((x, k, a) => x.deps.every((dep) => a.findIndex((y) => y.slug === dep) < k));
  const sel = all.find((x) => x.id === L.sel);
  const row = (x) => {
    const i = x.item ? items.findIndex((y) => y.slug === x.item.slug) : -1;
    const open = () => (x.todo ? ((L.sel = x.id), draw()) : go("flow", x.id));
    return h("tr", { key: x.id, class: x.id === L.sel ? "on" : "" }, h("td", { class: "num", "data-l": "順番" }, x.num === "—" ? i + 1 : x.num), h("td", null, h("button", { type: "button", class: "link", css: { color: "inherit", "font-size": "14px", "text-align": "left" }, onclick: open }, x.name)), h("td", { "data-l": "できること" }, x.goal || "–"), h("td", { "data-l": "先に要る機能" }, x.item ? x.item.deps.join("、") || "なし" : "–"), h("td", null, tagOf(x)),
      h("td", null, x.todo && h("span", { css: { display: "flex" } }, [["up", -1, "上へ"], ["down", 1, "下へ"]].map(([icon, dir, t]) => h("button", { type: "button", class: "link", css: { padding: "0 12px" }, "aria-label": `${x.name}を${t}`, disabled: S.busy || !canSwap(i, i + dir), onclick: () => save(swap(i, i + dir), "順番を変えました") }, ic(icon))))));
  };
  const add = async (e) => {
    e.preventDefault();
    const slug = (L.slug || "").trim();
    if (await save([...items, { slug, goal: L.goal || "", deps: L.dep ? [L.dep] : [] }], `${slug} を足しました`)) S.led = { kind };
    draw();
  };
  const done = count("done");
  return [top("機能台帳", "このアプリで作る機能の一覧と、それぞれがいまどこか", d.asks.length > 0 && btn(`承認待ち ${d.asks.length}件へ`, () => go("approvals"), { cls: "blue", icon: PAGES[3][2] })),
    !d.ledger.exists && h("section", { class: "glass card" }, head("機能台帳がまだありません", "いくつかの機能を、順番を決めて作るときに使います。1つだけ作るなら、なくてもかまいません。", btn("台帳を作る", () => send("/api/ledger/start", {}, "台帳を作りました"), { cls: "blue", icon: "plus", disabled: S.busy }))),
    d.ledger.exists && d.ledger.errors.length > 0 && h("div", { class: "warnbox" }, `台帳に直すところがあります\n${d.ledger.errors.map((e) => "・" + e).join("\n")}`),
    ledgerWaits() && items.length > 0 && h("section", { class: "glass card" }, head("一覧と順番が、まだ承認されていません", "承認すると、上から順に始められます。", btn("中身を見て承認する", () => go("approvals", "features"), { cls: "blue" }))),
    h("div", { class: "row" },
      h("section", { class: "glass card", css: { flex: "999 1 560px" } }, head("作る順番", "名前を押すと、その機能のフローが開きます", chips([["all", `すべて ${all.length}`], ["now", `途中 ${count("now")}`], ["todo", `これから ${count("todo")}`]], kind, (k) => ((L.kind = k), draw()), "しぼりこみ")),
        all.length ? h("div", { class: "scroll" }, h("table", { class: "t stack" }, h("thead", null, h("tr", null, ["順番", "名前", "できるようになること", "先に要る機能", "いまどこ", "動かす"].map((t) => h("th", null, t)))), h("tbody", null, all.filter(kinds[kind]).map(row)))) : none("まだ機能がありません")),
      h("div", { class: "col", css: { flex: "1 1 250px" } },
        h("section", { class: "glass card" }, h("h2", null, "進み具合"), h("p", null, h("strong", { css: { "font-size": "34px" } }, done), ` / ${all.length} 件が完了`), h("div", { class: "seg", css: { "margin-top": "6px" } }, all.map((x) => h("i", { class: x.done ? "done" : x.todo ? "" : "now", css: { height: "10px" } }))), h("p", { class: "sub", css: { "margin-top": "6px" } }, `完了 ${done}・途中 ${count("now")}・これから ${count("todo")}`)),
        sel && sel.todo && h("section", { class: "glass card" }, h("p", { class: "sub" }, "選んだ機能"), h("h2", null, sel.name), h("p", null, sel.goal), h("p", { class: "sub", css: { "margin-top": "10px" } }, `先に要る機能：${sel.item.deps.join("、") || "なし"}`), h("p", { class: "sub" }, `これを待っている機能：${items.filter((y) => y.deps.includes(sel.name)).map((y) => y.slug).join("、") || "なし"}`), h("p", { class: "sub" }, d.ledger.next === sel.name ? "次に始められます。Claude Code で /ai-dev:dev と入れてください。" : ""), btn("台帳から消す", () => confirm(`${sel.name} を台帳から消しますか？`) && save(items.filter((y) => y.slug !== sel.name), "台帳から消しました"), { icon: "trash", cls: "red", disabled: S.busy || items.some((y) => y.deps.includes(sel.name)) })),
        d.ledger.exists && h("form", { class: "glass card", onsubmit: add }, h("h2", { css: { "margin-bottom": "10px" } }, "機能を足す"),
          h("label", { class: "field" }, "名前（英小文字とハイフン）", h("input", { required: true, pattern: "[a-z0-9]+(-[a-z0-9]+)*", placeholder: "例：stock-graph", value: L.slug || "", oninput: (e) => (L.slug = e.target.value) })),
          h("label", { class: "field" }, "できるようになること", h("input", { required: true, maxlength: 200, placeholder: "例：在庫の動きを月ごとに見る", value: L.goal || "", oninput: (e) => (L.goal = e.target.value) })),
          h("label", { class: "field" }, "先に要る機能", h("select", { value: L.dep || "", onchange: (e) => (L.dep = e.target.value) }, h("option", { value: "" }, "なし"), items.map((y) => h("option", { value: y.slug }, y.slug)))),
          h("button", { class: "btn blue", css: { "margin-top": "14px" }, disabled: S.busy }, ic("plus", 17, 2), "最後に足す"), h("p", { class: "sub", css: { "margin-top": "8px" } }, "足したり動かしたりすると、もう一度承認が要ります。"))))];
}

// ---- レビュー

const reviewed = () => S.data.features.filter((f) => f.findings !== null);
function reviewPage() {
  const x = feature(S.sel);
  const d = x && S.detail[x.id];
  const title = top("レビュー", "機械と別のAIが、できたものを確かめた結果", x && x.ask && ["review", "acceptance"].includes(x.ask.kind) && btn(`${WHAT[x.ask.kind]}の承認へ`, () => go("approvals", x.id), { cls: "blue", icon: PAGES[3][2] }));
  if (!x) return [title, noFeature()];
  const pick = S.data.features.length > 1 && h("div", null, chips(S.data.features.slice(-12).map((f) => [f.id, nameOf(f)]), x.id, (id) => go("review", id), "機能"));
  if (!d) return [title, pick, h("section", { class: "glass card" }, none("読み込んでいます…"))];
  if (!d.check && !d.verdict && !d.findings.length) return [title, pick, h("section", { class: "glass card" }, h("div", { class: "idle" }, h("h2", null, "まだレビューの記録がありません"), h("p", null, x.hasDocs ? `${where(x)}。レビューの工程に入ると、ここに結果が出ます。` : "この機能の文書は、今のブランチにありません。")))];
  const c = d.check;
  const open = d.findings.filter((f) => f.open);
  const stale = c && !c.fresh;
  const bad = (c && !c.ok) || (d.verdict && !d.verdict.ok) || open.some((f) => f.severity === "blocker");
  const wait = !c || !d.verdict || stale;
  const S1 = S.data.settings;
  const line = (ok, t, v) => h("div", { class: "li" }, dot(ok === null ? "none" : ok ? "ok" : "ng", "big"), h("b", { css: { flex: "1" } }, t), h("span", { class: "sub" }, v));
  const auto = d.acs.filter((a) => !a.manual);
  const covered = auto.filter((a) => a.tests && a.tests.length);
  const kinds = ["すべて", ...new Set(d.findings.map((f) => f.severity))];
  const list = d.findings.filter((f) => S.findKind === "すべて" || f.severity === S.findKind);
  const most = Math.max(1, ...reviewed().map((f) => f.findings));
  return [title, pick,
    h("section", { class: "glass card", css: { display: "flex", "flex-wrap": "wrap", gap: "18px", "align-items": "center" } }, h("span", { class: `dot ${bad ? "ng" : wait ? "none" : "ok"}`, css: { width: "56px", height: "56px" } }, ic(bad ? "ng" : wait ? "none" : "ok", 30, 3)), h("div", { css: { flex: "1 1 260px" } }, h("span", { class: "sub" }, nameOf(x)), h("div", { css: { "font-size": "24px", "font-weight": "700" } }, bad ? "直すところがあります" : wait ? "確かめている途中" : "合格"), h("p", null, bad ? `機械の確認の問題 ${c ? c.errors || 0 : 0}件・直していない指摘 ${open.length}件` : stale ? "確かめたあとに、コードが変わっています" : wait ? "機械の確認か、別のAIの判定を待っています" : "直さないと進めない指摘は、残っていません")), h("div", null, h("span", { class: "sub" }, "直しに戻った回数（3回で人に聞く）"), h("div", { css: { "font-size": "20px", "font-weight": "700" } }, `${d.fixRounds}回`))),
    h("div", { class: "grid2" },
      h("section", { class: "glass card" }, h("h2", null, "機械の確認"), c ? [h("p", { class: "sub" }, `${when(c.at)} に確かめた`), line(c.ok, "すべての確認", c.ok ? "問題なし" : `問題 ${c.errors}件`), line(c.tests ? !c.tests.failed : null, "テスト", c.tests ? `${c.tests.total - c.tests.failed} / ${c.tests.total}件` : "件数を読み取れませんでした"), line(c.coverage === null ? null : c.coverage >= S1.coverage_min, "カバレッジ", c.coverage === null ? "測った記録なし" : `${c.coverage}%（基準は${S1.coverage_min}%）`), line(auto.length ? covered.length === auto.length : null, "決まりとテストの対応", `${covered.length} / ${auto.length}`), line(!d.exceptions.length, "テストを先に書いた記録", d.exceptions.length ? `例外 ${d.exceptions.length}件` : "すべてあり")] : none("まだ確かめていません"),
        d.checksDoc && h("details", null, h("summary", { css: { "min-height": "44px", "line-height": "44px", cursor: "pointer", "font-weight": "700", color: "#1767be" } }, "くわしい結果を読む"), h("div", { class: "doc" }, markdown(d.checksDoc)))),
      h("section", { class: "glass card" }, h("h2", null, "機能ごとの指摘の数"), h("p", { class: "sub" }, "レビューで見つかった件数"), reviewed().length ? reviewed().slice(-8).map((f) => hbar(f.name, f.findings, most, `${f.findings}件`, { hi: f.id === x.id })) : none("まだ指摘の記録がありません"))),
    h("section", { class: "glass card" }, head("別のAIの指摘", "実装していないAIが見つけたもの。押すと詳しく出ます", kinds.length > 2 && chips(kinds.map((k) => [k, k]), S.findKind, (k) => ((S.findKind = k), draw()), "重さ")),
      list.length ? h("div", { class: "scroll" }, h("table", { class: "t stack" }, h("thead", null, h("tr", null, ["ID", "重さ", "指摘", "対象", "原因", "状態"].map((t) => h("th", null, t)))), h("tbody", null, list.map((f) => h("tr", { key: f.id, class: S.form.find === f.id ? "on" : "" }, h("td", { class: "num nb" }, f.id), h("td", null, h("span", { class: `tag ${{ blocker: "bad", major: "warn" }[f.severity] || "none"}` }, f.severity)), h("td", null, h("button", { type: "button", class: "link", css: { color: "inherit", "text-align": "left", "font-size": "14px" }, "aria-expanded": String(S.form.find === f.id), onclick: () => ((S.form.find = S.form.find === f.id ? null : f.id), draw()) }, h("span", null, inline(f.text || f.id)))), h("td", { "data-l": "対象" }, f.ref || "–"), h("td", { class: "nb", "data-l": "原因" }, f.cause || "–"), h("td", { class: "nb", "data-l": "状態" }, h("b", null, f.open ? "未解決" : "解決済み"))))))) : none("指摘はありません"),
      list.filter((f) => f.id === S.form.find).map((f) => h("div", { class: "inset", css: { padding: "14px 18px", "margin-top": "12px" } }, [["場所", f.place], ["状態", f.state]].map(([t, v]) => h("div", { class: "li" }, h("span", { class: "a" }, t), h("span", { class: "b" }, v || "–"))))))];
}
// ---- テスト結果

function testsPage() {
  const D = S.data;
  const x = feature(S.sel);
  const d = x && S.detail[x.id];
  const t = S.test || {};
  const withCov = D.features.filter((f) => f.check && f.check.coverage !== null).slice(-6);
  const counted = D.runs.filter((r) => r.tests);
  const q = (S.form.tq || "").toLowerCase();
  const acs = d ? d.acs.filter((a) => `${a.id} ${a.text} ${(a.tests || []).join(" ")}`.toLowerCase().includes(q)) : [];
  const fresh = d && d.check && d.check.ok && d.check.fresh;
  const last = D.tests;
  return [top("テスト結果", "決まりが守られているかを、機械が確かめた結果", btn(t.running ? "テストを動かしています…" : "もう一度動かす", () => send("/api/test", {}, "テストを始めました"), { cls: "blue", icon: PAGES[5][2], disabled: S.busy || t.running || !D.settings.test_command })),
    h("div", { class: "grid3" },
      h("section", { class: "glass card" }, h("h2", null, last ? (last.failed ? `${last.failed}件が失敗` : "すべて合格") : "まだ数えた記録がありません"), last ? [h("p", null, h("strong", { class: "num", css: { "font-size": "40px" } }, last.total - last.failed), ` / ${last.total}件`), h("div", { class: "hb", css: { display: "block" } }, h("div", { class: "track" }, h("i", { css: { width: `${last.total ? ((last.total - last.failed) / last.total) * 100 : 0}%`, background: last.failed ? "#b3261e" : "#1767be" } }))), h("p", { class: "sub" }, `最後に確かめた時刻：${when(D.testsAt)}`)] : h("p", { class: "sub" }, "「もう一度動かす」か、レビューの機械チェックで記録されます。")),
      h("section", { class: "glass card" }, h("h2", null, "カバレッジ"), h("p", { class: "sub" }, `点線は基準の${D.settings.coverage_min}%`), withCov.length ? withCov.map((f) => hbar(f.name, f.check.coverage, 100, `${f.check.coverage}%`, { hi: x && f.id === x.id, mark: D.settings.coverage_min })) : none("レビューの機械チェックで測ると、ここに出ます")),
      h("section", { class: "glass card" }, h("h2", null, "テストの数の動き"), h("p", { class: "sub" }, "確かめたときの合計"), counted.length ? lineChart(counted.slice(-12).map((r) => [when(r.at).split(" ")[0], r.tests.total]), "件") : none("まだ記録がありません"))),
    t.result && h("section", { class: "glass card" }, head(t.result.ok ? "テストは通りました" : "テストは通りませんでした", `${when(t.result.at)}・${t.result.sec}秒${t.result.tests ? `・${t.result.tests.total}件のうち${t.result.tests.failed}件が失敗` : ""}`), h("pre", { class: "out", tabindex: "0", "aria-label": "テストの出力" }, t.result.tail || "（出力はありません）")),
    !x ? noFeature() : h("section", { class: "glass card" }, head("決まりごとのテスト", nameOf(x), D.features.length > 1 && chips(D.features.slice(-6).map((f) => [f.id, f.name]), x.id, (id) => go("tests", id), "機能"), search("決まり・テストを検索", S.form.tq || "", (v) => ((S.form.tq = v), draw()))),
      !d ? none("読み込んでいます…") : acs.length ? h("div", { class: "scroll" }, h("table", { class: "t stack" }, h("thead", null, h("tr", null, ["決まり", "できること", "確かめ方", "テスト", "結果"].map((i) => h("th", null, i)))), h("tbody", null, acs.map((a) => {
        const has = a.tests && a.tests.length;
        const [txt, cls] = a.manual ? (a.result === "pass" ? ["合格", ""] : a.result === "fail" ? ["不合格", "bad"] : ["受け入れで見る", "none"]) : !has ? ["これから作る", "none"] : fresh ? ["合格", ""] : ["テストあり", "ai"];
        return h("tr", { key: a.id }, h("td", { class: "num nb" }, a.id), h("td", null, h("b", null, inline(a.text))), h("td", { class: "nb", "data-l": "確かめ方" }, a.manual ? "人が確かめる" : "自動テスト"), h("td", { "data-l": "テスト" }, has ? a.tests.join("、") : "–"), h("td", null, h("span", { class: `tag ${cls}` }, txt)));
      })))) : none(q ? "見つかりませんでした" : x.hasDocs ? "まだ決まり（AC）がありません。要件ができると、ここに出ます。" : "この機能の文書は、今のブランチにありません。"))];
}

// ---- 操作ログ

function logPage() {
  const L = S.log;
  const today = new Date();
  const days = Array.from({ length: 7 }, (_, i) => new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6 + i));
  const logs = S.data.log;
  const byDay = days.map((d) => {
    const own = logs.filter((e) => dayOf(new Date(e.at)) === dayOf(d));
    return { d, all: own.length, fence: own.filter((e) => e.kind === "fence").length };
  });
  const most = Math.max(1, ...byDay.map((x) => x.all));
  const fences = {};
  for (const e of logs) if (e.kind === "fence" && new Date(e.at) >= days[0]) fences[e.detail] = (fences[e.detail] || 0) + 1;
  const top5 = Object.entries(fences).sort((a, b) => b[1] - a[1]).slice(0, 5);
  const q = L.q.toLowerCase();
  const list = logs.filter((e) => (L.who === "すべて" || e.who === L.who) && (!L.day || dayOf(new Date(e.at)) === L.day) && `${e.text} ${e.detail} ${e.feature}`.toLowerCase().includes(q));
  return [top("操作ログ", "人・AI・機械がしたことと、柵が止めたことの記録"),
    h("div", { class: "row" },
      h("section", { class: "glass card", css: { flex: "2 1 420px" } }, head("日ごとの記録の数", "棒を押すと、その日だけ出ます", h("span", { class: "sub" }, "赤は、柵が止めた分")), h("div", { class: "bars" }, byDay.map((x) => h("button", { type: "button", "aria-pressed": String(L.day === dayOf(x.d)), "aria-label": `${x.d.getMonth() + 1}月${x.d.getDate()}日 ${x.all}件、柵が止めた ${x.fence}件`, onclick: () => ((L.day = L.day === dayOf(x.d) ? "" : dayOf(x.d)), draw()) }, x.all, x.fence > 0 && h("i", { class: "red", css: { height: `${Math.max(3, (x.fence / most) * 110)}px` } }), h("i", { css: { height: `${((x.all - x.fence) / most) * 110}px`, "border-radius": x.fence ? "0" : "4px 4px 0 0" } })))), h("div", { class: "labs" }, byDay.map((x) => h("span", null, `${x.d.getMonth() + 1}/${x.d.getDate()}`)))),
      h("section", { class: "glass card", css: { flex: "1 1 280px" } }, h("h2", null, "柵が止めたもの"), h("p", { class: "sub" }, `この7日間で${Object.values(fences).reduce((a, b) => a + b, 0)}件`), top5.length ? top5.map(([t, n]) => h("div", { class: "li" }, h("span", { class: "b" }, t), h("b", null, `${n}件`))) : none("止めた操作はありません"))),
    h("section", { class: "glass card" }, head(`記録 ${list.length}件`, L.day && `${L.day.slice(5).replace("-", "/")} だけ`, chips(["すべて", "人", "AI", "機械", "柵"].map((w) => [w, w === "柵" ? "柵が止めた" : w]), L.who, (w) => ((L.who = w), draw()), "だれ"), search("操作を検索", L.q, (v) => ((L.q = v), draw()))),
      list.length ? h("div", { class: "scroll" }, h("table", { class: "t stack" }, h("thead", null, h("tr", null, ["時刻", "だれ", "したこと", "機能"].map((t) => h("th", null, t)))), h("tbody", null, list.slice(0, 200).map((e) => h("tr", null, h("td", { class: "num nb" }, when(e.at)), h("td", null, h("span", { css: { display: "flex", gap: "6px", "align-items": "center", "white-space": "nowrap" } }, ic(e.who, 15), e.who)), h("td", null, h("b", null, e.text), e.kind === "fence" && [" ", h("span", { class: "tag bad" }, "柵が止めた")], e.detail && h("span", { class: "sub", css: { display: "block" } }, e.detail)), h("td", { class: "nb" }, e.feature ? nameOf(feature(e.feature) || { num: "—", name: e.feature }) : "")))))) : none("記録はありません"), list.length > 200 && h("p", { class: "sub" }, "新しい200件を出しています")),
    h("p", { class: "sub" }, "柵が止めた記録には、コマンドの中身を残しません（秘密の文字が入っていることがあるため）。")];
}

// ---- 設定

function settingsPage() {
  const now = S.data.settings;
  if (!S.set || !S.set.dirty) S.set = { base: now, v: structuredClone(now), dirty: false, add: (S.set && S.set.add) || {} };
  const { v, add } = S.set;
  const touch = () => ((S.set.dirty = JSON.stringify(v) !== JSON.stringify(S.set.base)), draw());
  const text = (key, label, sub, place) => h("label", { class: "field" }, label, h("input", { value: v[key], placeholder: place || "", spellcheck: "false", maxlength: 500, oninput: (e) => ((v[key] = e.target.value), touch()) }), sub && h("span", { class: "sub" }, sub));
  const list = (key, label, sub, place, foot) => {
    const put = (e) => {
      e.preventDefault();
      const t = (add[key] || "").trim();
      if (t && !v[key].includes(t)) v[key] = [...v[key], t];
      add[key] = "";
      touch();
    };
    return h("section", { class: "glass card" }, h("h2", null, label), h("p", { class: "sub" }, sub), h("div", { css: { display: "flex", "flex-wrap": "wrap", gap: "8px", margin: "12px 0" } }, v[key].map((t) => h("span", { class: "tagx" }, t, h("button", { type: "button", "aria-label": `${t} を消す`, onclick: () => ((v[key] = v[key].filter((x) => x !== t)), touch()) }, "✕"))), !v[key].length && h("span", { class: "sub" }, "まだありません")), h("form", { css: { display: "flex", gap: "8px" }, onsubmit: put }, h("input", { class: "in", css: { margin: "0", flex: "1" }, "aria-label": `${label}を足す`, placeholder: place, value: add[key] || "", oninput: (e) => (add[key] = e.target.value) }), h("button", { class: "btn" }, ic("plus", 17, 2), "足す")), foot && h("p", { class: "sub", css: { "margin-top": "8px" } }, foot));
  };
  const save = async () => {
    const set = {};
    for (const k of Object.keys(v)) if (k !== "profiles" && JSON.stringify(v[k]) !== JSON.stringify(S.set.base[k])) set[k] = k === "phase_profiles" ? Object.fromEntries(v[k].filter((p, i) => p.value !== S.set.base[k][i].value).map((p) => [p.phase, p.value])) : v[k];
    if (await send("/api/settings", { base: S.set.base, set }, "設定を保存しました")) {
      S.set = null;
      draw();
    }
  };
  return [top("設定", "このアプリの決まり。変えられるのは人だけです", h("b", { class: "sub" }, S.set.dirty ? "保存していない変更があります" : "変更はありません"), btn("元に戻す", () => ((S.set = null), draw()), { icon: "back", disabled: !S.set.dirty }), btn("保存", save, { icon: "ok", cls: "blue", disabled: S.busy || !S.set.dirty })),
    h("div", { class: "grid2" },
      h("section", { class: "glass card" }, head("確かめ方", "テストとカバレッジの決まり。コマンドは、このPCで動きます"), text("test_command", "テストのコマンド", "空にはできません", "例：npm test"), text("test_file_command", "1ファイルだけ動かすコマンド", "{files} にファイル名が入ります。空なら、いつも全部動かします", "例：node --test {files}"), text("lint_command", "コードの書き方を見るコマンド", "なくても進めます", "例：npm run lint"), text("coverage_command", "カバレッジを測るコマンド", "なくても進めます", "例：npx c8 npm test"),
        h("label", { class: "field" }, `カバレッジの基準：${v.coverage_min}%`, h("input", { type: "range", min: 0, max: 100, value: v.coverage_min, oninput: (e) => ((v.coverage_min = Number(e.target.value)), touch()) })), h("label", { class: "field" }, `同時に進めるタスクの数：${v.max_parallel}`, h("input", { type: "range", min: 1, max: 10, value: v.max_parallel, oninput: (e) => ((v.max_parallel = Number(e.target.value)), touch()) }))),
      h("section", { class: "glass card" }, head("工程ごとのAIの型", v.profiles.map((p) => `${p.label}（${p.model || "指定なし"}）`).join("・")), v.phase_profiles.map((p) => h("div", { class: "li" }, h("b", { css: { flex: "1" } }, p.label), chips(v.profiles.map((x) => [x.key, x.label]), p.value, (k) => ((p.value = k), touch()), `${p.label}の型`)))),
      list("high_paths", "高リスクにする場所", "ここを変えるときは、計画とレビューも人が承認します", "例：src/order/", "ログイン・お金・秘密情報・DBの形などは、書かなくても高リスクになります"),
      list("allowed_mcp", "使ってよい外部の道具", "書いていない道具の、書きかえや送信は、柵が止めます", "例：mcp__filesystem__write_file", "許した道具は工程の確認を通りません。必要なものだけにします"),
      list("real_db", "本物のDBの場所", "ここに書いた文字が入ったコマンドを、柵が止めます", "例：prod-db.example.com"),
      list("secret_files", "秘密のファイル", "標準のもの（.env など）に足して、AIに読ませません", "例：config/keys.json"),
      h("section", { class: "glass card" }, head("いつも効いている柵", "ここからは切れません"), ["AIの push・main へのマージを止める", "秘密のファイルを読ませない", "承認した文書を書きかえさせない", "承認は人の答えだけを記録する"].map((t) => h("div", { class: "li" }, ic(PAGES[3][2]), h("span", { css: { flex: "1" } }, t), h("b", { css: { color: "#1767be" } }, "有効")))),
      h("section", { class: "glass card" }, head("質問集", "AIが人に聞くことの一覧"), text("question_context", "質問集の場所", "このファイルを直すと、次の質問から変わります", "docs/question-context.md"))),
    h("p", { class: "sub" }, ".ai-dev/config.json に保存します。git での記録は、次のコミットで残ります。")];
}

// ---- 描く

const SCREENS = { dashboard, features: featuresPage, flow: flowPage, approvals, review: reviewPage, tests: testsPage, log: logPage, settings: settingsPage };

// 今の状態から、画面全体を描く。
function draw() {
  const app = document.getElementById("app");
  if (S.gate || !S.data) {
    document.title = "ai-dev 管理画面";
    return patch(app, h("div", { class: "gate", key: "gate" }, h("div", { class: "glass" }, h("h1", null, S.gate ? "画面を開き直してください" : "読み込んでいます…"), S.gate && h("p", null, S.gate))));
  }
  const n = S.data.asks.length;
  const name = PAGES.find(([p]) => p === S.page)[1];
  document.title = `${n ? `(${n}) ` : ""}${name} - ${S.data.app}`;
  patch(app, h("div", { key: "main" }, h("div", { class: "layout" },
    h("nav", { class: "menu glass", "aria-label": "メニュー" }, h("div", { class: "brand" }, h("span", { class: "logo blue" }, ic(PAGES[2][2], 22)), h("span", null, S.data.app, h("small", null, "ai-dev で作っているアプリ"))), PAGES.map(([p, t, i]) => h("a", { href: `#/${p}`, "aria-current": p === S.page ? "page" : null }, ic(i, 20), h("span", null, t), p === "approvals" && n > 0 && h("b", { "aria-label": `${n}件` }, n)))),
    h("main", { key: S.page }, S.lost && h("div", { class: "warnbox", role: "alert" }, "管理画面のサーバーにつながりません。起動したターミナルが開いているか、確かめてください。"), SCREENS[S.page]())),
    h("div", { "aria-live": "polite" }, S.toast && h("div", { class: `toast ${S.toast.bad ? "bad" : ""}` }, S.toast.text))));
  showNode();
}

// フローの図で、選んだステップ（なければ今いるステップ）が隠れていたら、見える所まで横に送る。人が自分で送ったあとは、ステップが変わるまで動かさない。
let shown = "";
function showNode() {
  const box = document.querySelector(".flow");
  const node = box && (box.querySelector(".node[aria-pressed=true]") || box.querySelector(".node.now"));
  const key = node ? `${S.page}/${S.sel}/${node.title}/${node.offsetLeft}` : "";
  if (key === shown) return;
  shown = key;
  if (node && (node.offsetLeft < box.scrollLeft || node.offsetLeft + node.offsetWidth > box.scrollLeft + box.clientWidth)) box.scrollLeft = node.offsetLeft - (box.clientWidth - node.offsetWidth) / 2;
}

// リンクの鍵を受け取ってから、画面を始める。
async function begin() {
  const once = location.hash.match(/^#once=([0-9a-f]+)$/);
  if (once) {
    history.replaceState(null, "", "#/approvals");
    try {
      const r = await api("/api/login", { once: once[1] });
      S.gate = "";
      sessionStorage.setItem(KEY, r.key);
    } catch (err) {
      S.gate = err.message;
    }
  } else if (!sessionStorage.getItem(KEY)) S.gate = "このタブには、画面の鍵がありません。管理画面を起動したターミナルで Enter を押すと、新しく開きます。";
  route();
}

addEventListener("hashchange", () => (location.hash.startsWith("#once=") ? begin() : route()));
addEventListener("beforeunload", (e) => {
  if ((S.flow && S.flow.dirty) || (S.set && S.set.dirty)) e.preventDefault();
});
// 前の確認が終わってから、次を待つ。
async function loop() {
  await refresh();
  setTimeout(loop, document.hidden ? POLL_MS * 3 : POLL_MS);
}
draw();
begin().then(loop);
