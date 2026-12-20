// 要望書（request.md）の中身の確認。あいまいな要望のまま先へ進むと、AI が補ったり仮定したりして進めることになるので、
// 承認の前に機械で止める。止めるのは次の3つ。
//   1) 「やりたいこと」が空
//   2) 「背景・なぜやりたいか」が空（なぜそうするかが分からないと、AI が理由を推測して決めてしまう）
//   3) あいまいな言葉・未決の言葉が残っている（「シンプル」「なるべく」「など」「未定」など）
// 3) は、人が「やりたいこと」を書き直すか、決定ログに、要望書の言葉を「」でくくって、何を指すかを書けば解消する。
//   例: | 2026-12-16 | 「シンプル」= ボタンは数字・四則・=・C だけ | … | 人 |
// 中身が具体的か、各項目に理由があるかは、機械では測りきれないので、進行役（/ai-dev:dev）の事前確認で人に聞く。
const { editBlock, parseTable } = require("./trace");
const { toLf } = require("./lock");
const { questionErrors } = require("./questions");

const SECTIONS = { want: "やりたいこと", background: "背景・なぜやりたいか", "out-of-scope": "やらないこと", notes: "補足" };
// 画面のイメージ（ui）は、好みや雰囲気を書く欄で、UI設計の流れで詰めるので、あいまいでもよい。
const VAGUE_IN = ["want", "out-of-scope", "notes"];
const UNDECIDED_IN = ["want", "background", "out-of-scope", "notes"];

// 人によって受け取り方が変わる言葉。AI がこれを読むと、中身を自分で決めてしまう。
const VAGUE = [
  "いい感じ", "良い感じ", "適当に", "適宜", "なるべく", "できるだけ", "出来るだけ", "できれば", "可能なら", "可能であれば",
  "ある程度", "それなり", "ちゃんと", "しっかり", "必要に応じて", "臨機応変",
  "使いやすい", "使いやすく", "分かりやすい", "分かりやすく", "わかりやすい", "わかりやすく", "見やすい", "見やすく",
  "きれいに", "綺麗に", "シンプル", "柔軟", "直感的", "快適", "便利", "高速", "速く", "早く", "素早く", "すばやく",
  "多め", "少なめ", "大きめ", "小さめ", "いろいろ", "色々", "さまざま", "様々", "など", "とか", "その他", "みたいな",
];
// 決まっていないことを示す言葉。
const UNDECIDED = ["未定", "未確認", "要検討", "検討中", "あとで決", "後で決", "要相談", "決まっていない", "TBD", "TODO"];

// HTML のコメント（<!-- -->）を取り除く。
function stripComments(s) {
  return s.replace(/<!--[\s\S]*?-->/g, "");
}

// EDIT の範囲の中身を、コメントを除いて取り出す。
function body(text, name) {
  return stripComments(editBlock(text, name)).trim();
}

// 決定ログの中で「」でくくられた言葉（要望書の言葉を引いたもの）。
function quotedInLog(text) {
  const { rows } = parseTable(editBlock(text, "decision-log"));
  const out = [];
  for (const row of rows) {
    for (const cell of Object.values(row)) for (const m of String(cell).matchAll(/「([^」]+)」/g)) out.push(m[1]);
  }
  return out;
}

// 要望書を確かめ、止める理由（errors）の一覧を返す。空なら承認を求めてよい。
function checkRequest(text) {
  const t = toLf(text);
  const errors = [];
  if (!body(t, "want")) errors.push("「やりたいこと」が空です。人に書いてもらってください。");
  const bg = body(t, "background");
  if (!bg) {
    errors.push("「背景・なぜやりたいか」が空です。なぜそうしたいのか（困っていること・目的・使う人と場面）を人に聞き、人の言葉で書いてください。");
  }
  const quoted = quotedInLog(t);
  const resolved = (word) => quoted.some((q) => q.includes(word));
  const seen = new Set();
  const scan = (names, words, kind) => {
    for (const name of names) {
      const lines = body(t, name).split("\n");
      for (const word of words) {
        const key = `${name}:${word}`;
        if (seen.has(key) || resolved(word)) continue;
        const line = lines.find((l) => l.includes(word));
        if (!line) continue;
        seen.add(key);
        errors.push(
          `「${SECTIONS[name]}」に${kind}「${word}」があります（${JSON.stringify(line.trim())}）。` +
            `人に具体的にしてもらい、「${SECTIONS[name]}」を書き直してもらうか、決定ログに「${word}」を「」でくくって、何を指すか・どう決めたかを書いてください。`,
        );
      }
    }
  };
  scan(UNDECIDED_IN, UNDECIDED, "決まっていないことを示す言葉");
  scan(VAGUE_IN, VAGUE, "あいまいな言葉");
  return { ok: errors.length === 0, errors };
}

// 要望書の中身（checkRequest）に加え、質問集の質問を人に聞き終えたかも確かめる。承認・request-check・show はこちらを使う。
function checkRequestDoc(root, text) {
  const errors = [...checkRequest(text).errors, ...questionErrors(root, toLf(text), "request")];
  return { ok: errors.length === 0, errors };
}

module.exports = { checkRequest, checkRequestDoc, VAGUE, UNDECIDED };
