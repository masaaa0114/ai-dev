// 画面を作る小さな部品。h() で形を書き、patch() が今の画面との違いだけを直す（入力中の文字や位置を失わないため）。
// 文章は必ず文字として入れる。HTML として入れる方法は用意しない（AI が書いた文書に、動く命令が混ざっていても動かないように）。
const SVG = "http://www.w3.org/2000/svg";

// 要素の形を作る。子の null・false は無視する。
export function h(tag, props, ...kids) {
  return { tag, props: props || {}, kids: kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false && k !== "") };
}

// 形から、本物の要素を作る。
function create(v, svg) {
  if (typeof v !== "object") return document.createTextNode(String(v));
  const inSvg = svg || v.tag === "svg";
  const el = inSvg ? document.createElementNS(SVG, v.tag) : document.createElement(v.tag);
  el.vnode = { tag: v.tag, props: {}, kids: [] };
  update(el, v, inSvg);
  return el;
}

// 属性・動きを1つ変える。
function setProp(el, name, value) {
  if (name.startsWith("on")) {
    const type = name.slice(2).toLowerCase();
    el.fns = el.fns || {};
    if (!el.fns[type]) el.addEventListener(type, (e) => el.fns[type] && el.fns[type](e));
    el.fns[type] = value;
  } else if (name === "value") {
    if (el.value !== String(value ?? "")) el.value = value ?? "";
  } else if (name === "checked" || name === "disabled" || name === "selected") el[name] = !!value;
  else if (name === "css") {
    for (const [k, x] of Object.entries(value || {})) el.style.setProperty(k, x);
  } else if (value === null || value === undefined || value === false) el.removeAttribute(name);
  else el.setAttribute(name, value === true ? "" : value);
}

// 今の要素を、新しい形に合わせる。
function update(el, v, svg) {
  const old = el.vnode;
  for (const k of Object.keys(old.props)) if (!(k in v.props) && k !== "key") setProp(el, k, k.startsWith("on") ? undefined : null);
  const last = [];
  for (const [k, x] of Object.entries(v.props)) {
    if (k === "key") continue;
    // select の値は、選択肢ができてから入れる。
    if (k === "value") last.push([k, x]);
    else if (k.startsWith("on") || k === "css" || k === "checked" || old.props[k] !== x) setProp(el, k, x);
  }
  children(el, v.kids, svg);
  for (const [k, x] of last) setProp(el, k, x);
  el.vnode = v;
}

// 子の並びを合わせる。key が同じものは、同じ要素を使い続ける。
function children(el, kids, svg) {
  const keyed = new Map();
  for (const n of el.childNodes) if (n.vnode && n.vnode.props.key !== undefined) keyed.set(n.vnode.props.key, n);
  kids.forEach((v, i) => {
    const at = el.childNodes[i] || null;
    const key = typeof v === "object" ? v.props.key : undefined;
    let n = key !== undefined ? keyed.get(key) || null : at;
    const fits = n && (typeof v === "object" ? n.vnode && n.vnode.tag === v.tag && n.vnode.props.key === key : n.nodeType === 3);
    if (!fits) {
      n = create(v, svg);
      if (at && key === undefined && !(at.vnode && at.vnode.props.key !== undefined)) el.replaceChild(n, at);
      else el.insertBefore(n, at);
      return;
    }
    if (n !== at) el.insertBefore(n, at);
    if (typeof v === "object") update(n, v, svg || v.tag === "svg");
    else if (n.data !== String(v)) n.data = String(v);
  });
  while (el.childNodes.length > kids.length) el.removeChild(el.lastChild);
}

// root の中身を、v の形にする。
export function patch(root, v) {
  children(root, [v], false);
}

// 文の中の `命令` と **強調** を形にする。
export function inline(text) {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*|<br\s*\/?>)/).filter(Boolean).map((t) => (/^<br/.test(t) ? h("br") : t[0] === "`" && t.length > 2 ? h("code", null, t.slice(1, -1)) : t.startsWith("**") && t.length > 4 ? h("b", null, t.slice(2, -2)) : t));
}

// Markdown の文書を、読みやすい形にする（見出し・表・箇条書き・コード・段落だけ）。
export function markdown(text) {
  const lines = text.replace(/\r\n/g, "\n").replace(/<!--[\s\S]*?-->\n?/g, "").split("\n");
  const out = [];
  const cells = (l) => l.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
  for (let i = 0; i < lines.length; ) {
    const l = lines[i];
    let m;
    if (!l.trim()) i++;
    else if (/^\s*```/.test(l)) {
      const code = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) code.push(lines[i]);
      i++;
      out.push(h("pre", null, code.join("\n") || " "));
    } else if ((m = l.match(/^(#{1,6})\s+(.*)/))) {
      out.push(h(m[1].length === 1 ? "h3" : m[1].length === 2 ? "h4" : "h5", null, inline(m[2])));
      i++;
    } else if (/^\s*\|/.test(l) && /^\s*\|?[\s:|-]+$/.test(lines[i + 1] || "")) {
      const head = cells(l);
      const rows = [];
      for (i += 2; i < lines.length && /^\s*\|/.test(lines[i]); i++) rows.push(cells(lines[i]));
      out.push(h("div", { class: "scroll", tabindex: "0", role: "group", "aria-label": "表" }, h("table", { class: "t" }, h("thead", null, h("tr", null, head.map((c) => h("th", null, inline(c))))), h("tbody", null, rows.map((r) => h("tr", null, head.map((_, k) => h("td", null, inline(r[k] || "")))))))));
    } else if (/^\s*([-*・]|\d+[.)])\s+/.test(l)) {
      const items = [];
      for (; i < lines.length && (m = lines[i].match(/^(\s*)([-*・]|\d+[.)])\s+(.*)/)); i++) {
        const box = m[3].match(/^\[([ xX])\]\s*(.*)/);
        items.push(h("li", { css: { "margin-left": `${Math.min(6, m[1].length) * 8}px`, "list-style": box || /\d/.test(m[2]) ? "none" : "" } }, /\d/.test(m[2]) ? m[2] + " " : "", box ? (box[1] === " " ? "☐ " : "☑ ") : "", inline(box ? box[2] : m[3])));
      }
      out.push(h("ul", null, items));
    } else if (/^\s*>/.test(l)) {
      out.push(h("p", { class: "sub" }, inline(l.replace(/^\s*>\s?/, ""))));
      i++;
    } else if (/^\s*-{3,}\s*$/.test(l)) i++;
    else {
      const para = [];
      for (; i < lines.length && lines[i].trim() && (!para.length || !/^\s*(#{1,6}\s|```|\||>|([-*・]|\d+[.)])\s)/.test(lines[i])); i++) para.push(lines[i].trim());
      out.push(h("p", null, para.flatMap((p, k) => (k ? [h("br"), ...inline(p)] : inline(p)))));
    }
  }
  return out;
}
