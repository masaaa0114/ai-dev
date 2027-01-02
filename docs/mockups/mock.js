/* 管理画面のモックの表示の仕組み（8画面で共通）。
   各画面の <template id="view"> に書いた {{名前}}・sc-for・sc-if・data-for に、
   Component の renderVals() が返す値を入れ、変わったところだけを画面に反映する。 */
(() => {
  const root = document.getElementById("app"), tpl = document.getElementById("view");
  const embedded = window.parent !== window && location.hash.length > 1; // 機能台帳・承認待ちの中で開いたフロー
  const props = {};
  let app, back;

  if (embedded) {
    try { Object.assign(props, JSON.parse(decodeURIComponent(location.hash.slice(1)))); } catch { /* 読めないときは、ふつうに開く */ }
    props.back = () => window.parent.postMessage("mock-back", "*");
    const base = document.createElement("base");
    base.target = "_top"; // メニューは、外側の画面ごと切り替える
    document.head.append(base);
  }
  window.addEventListener("message", (e) => {
    const frame = root.querySelector("iframe");
    if (frame && e.source === frame.contentWindow && e.data === "mock-back") back?.();
  });

  const get = (path, v) => path.trim().split(".").reduce((o, k) => (o == null ? o : o[k]), v);
  const hole = (s, v) => get(s.slice(2, -2), v);
  const fill = (s, v) => s.replace(/\{\{(.+?)\}\}/g, (_, p) => get(p, v) ?? "");

  function build(node, v, out) {
    if (node.nodeType === 3) { out.append(fill(node.data, v)); return; }
    if (node.nodeType !== 1) return;
    const tag = node.localName, kids = (to, vals) => { for (const c of node.childNodes) build(c, vals, to); };
    const loop = (list, as, to) => { for (const x of hole(list, v)) kids(to, { ...v, [as]: x }); };
    if (tag === "sc-for") { loop(node.getAttribute("list"), node.getAttribute("as"), out); return; }
    if (tag === "sc-if") { if (hole(node.getAttribute("value"), v)) kids(out, v); return; }
    if (tag === "mock-flow") { // フローの画面を、選んだ機能のタブで重ねて開く
      const frame = document.createElement("iframe");
      back = v.flowBack;
      frame.title = "フロー";
      frame.setAttribute("src", "flow.html#" + encodeURIComponent(JSON.stringify({ open: v.flowF, from: v.flowFrom })));
      frame.setAttribute("style", "position:fixed;inset:0;width:100%;height:100%;border:0");
      out.append(frame);
      return;
    }
    const el = node.cloneNode(false);
    el._on = {};
    for (const a of [...el.attributes]) {
      if (a.name.startsWith("on")) {
        const ev = a.name === "onchange" && tag !== "select" ? "input" : a.name.slice(2);
        el._on[ev] = hole(a.value, v);
        el.removeAttribute(a.name);
      } else if (a.name === "data-options") {
        for (const o of hole(a.value, v)) el.append(new Option(o.t, o.v));
        el.removeAttribute(a.name);
      } else if (a.name === "disabled") {
        if (!hole(a.value, v)) el.removeAttribute(a.name);
      } else if (a.value.includes("{{") && a.name !== "data-for") el.setAttribute(a.name, fill(a.value, v));
    }
    if (node.hasAttribute("data-for")) { // 表の行のくり返し
      loop(node.getAttribute("data-for"), node.getAttribute("data-as"), el);
      el.removeAttribute("data-for");
      el.removeAttribute("data-as");
    } else kids(el, v);
    out.append(el);
  }

  function listen(el, on) {
    el._now = on;
    el._bound ??= new Set();
    for (const ev in on) if (!el._bound.has(ev)) { el._bound.add(ev); el.addEventListener(ev, (e) => el._now[ev]?.(e)); }
  }
  function ready(el) {
    if (el.nodeType !== 1) return;
    listen(el, el._on || {});
    el.childNodes.forEach(ready);
    if (el.hasAttribute("value") && "value" in el) el.value = el.getAttribute("value");
  }
  function patch(old, neu) {
    const a = [...old.childNodes], b = [...neu.childNodes];
    b.forEach((n, i) => {
      const o = a[i];
      if (!o) { old.append(n); ready(n); return; }
      if (o.nodeType !== n.nodeType || o.nodeName !== n.nodeName) { o.replaceWith(n); ready(n); return; }
      if (n.nodeType === 3) { if (o.data !== n.data) o.data = n.data; return; }
      for (const t of [...o.attributes]) if (!n.hasAttribute(t.name)) o.removeAttribute(t.name);
      for (const t of n.attributes) if (o.getAttribute(t.name) !== t.value) o.setAttribute(t.name, t.value);
      listen(o, n._on || {});
      patch(o, n);
      if (n.hasAttribute("value") && "value" in o && o.value !== n.getAttribute("value")) o.value = n.getAttribute("value");
    });
    a.slice(b.length).forEach((o) => o.remove());
  }
  function draw() {
    const next = document.createElement("div"), v = app.renderVals();
    for (const c of tpl.content.childNodes) build(c, v, next);
    patch(root, next);
  }

  window.DCLogic = class {
    props = props;
    setState(o) { Object.assign(this.state, o); draw(); }
  };
  window.startMock = (Component) => { app = new Component(); draw(); app.componentDidMount?.(); };
})();
