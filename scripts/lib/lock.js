// LOCK の範囲のチェック。
// テンプレートの中で <!-- EDIT:名前 --> と <!-- /EDIT:名前 --> に挟まれた部分だけが書いてよい範囲で、
// それ以外（見出し・章の順番・説明文）はすべて LOCK の範囲とみなす。
const EDIT_BLOCK = /<!-- EDIT:([\w-]+) -->[\s\S]*?<!-- \/EDIT:\1 -->/g;

// 改行を LF にそろえる。
function toLf(text) {
  return text.replace(/\r\n/g, "\n");
}

// コピーするときに埋める値（{{NNN}} と {{feature}}）。
function render(template, vars) {
  return toLf(template)
    .replace(/\{\{NNN\}\}/g, vars.NNN)
    .replace(/\{\{feature\}\}/g, vars.feature);
}

// EDIT の範囲の中身を空にした「骨組み」を返す。
function skeleton(text) {
  return toLf(text).replace(EDIT_BLOCK, (_, name) => `<!-- EDIT:${name} --><!-- /EDIT:${name} -->`);
}

// 骨組みが同じなら LOCK の範囲は守られている。違えば、最初に違う行を理由として返す。
function checkLock(renderedTemplate, doc) {
  const a = skeleton(renderedTemplate).split("\n");
  const b = skeleton(doc).split("\n");
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) {
      return {
        ok: false,
        reason:
          `LOCK の範囲が変わっています（EDIT の範囲の外の ${i + 1} 行目付近）。` +
          `テンプレート: ${JSON.stringify(a[i] ?? "(なし)")} / 変更後: ${JSON.stringify(b[i] ?? "(なし)")}`,
      };
    }
  }
  return { ok: true };
}

module.exports = { render, skeleton, checkLock, toLf };
