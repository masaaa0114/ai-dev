# 受け入れの画面確認：確認用サーバーと、画面幅ごとの計測

受け入れの工程で、画面を Chrome 連携（`mcp__claude-in-chrome__*`）で確かめるときの手順です。実際に 003-asset-list・004-fix-pc-card-columns の受け入れで使った方法をまとめました。

## 1. 確認用サーバーを立てる（本物の `.env`・実データには触れない）
- 使い捨ての環境で立てる。**一時の DB ファイル、その場で作ったテスト用のパスワードとセッション鍵、空いているポート**を使う。本物の `.env` と本物の DB は使わない。
- 起動の直前に、確認に必要なデータを一時 DB に入れる（例：3 件セットに、長い名称・最大額・損益ゼロを足す）。
- アプリがパスワードの照合値（ハッシュ）を環境変数で受けるなら、起動用の小さなスクリプトを**スクラッチ用の場所**（プロジェクトの外）に置き、その中でハッシュと鍵を作って環境変数に入れてから、アプリの起動を呼ぶ。
- ログインは、**自分で立てたローカルの確認用サーバー（127.0.0.1）に、自分で作ったテスト用パスワードを入れる場合だけ**行う。本物のパスワードは入れない。
- 終わったら、サーバーを止め（ポートの待ち受けがなくなったか確かめる）、開いたタブを閉じる。

## 2. 画面幅ごとの計測（Chrome のウィンドウは 360px まで小さくできない）
ウィンドウのリサイズでは、360px の画面幅にできない（最小幅の制限がある）。代わりに、**同じ画面を、幅を決めた iframe で開いて計測する**。同じ origin の画面なら、`contentDocument` から寸法や算出後のスタイルを読める。

```js
const open = async (path, w) => {
  const f = document.createElement('iframe');
  // 高さを大きく取る（縦スクロールバーが出ると、画面幅が 15px 狭くなって計測がずれる）
  f.style.cssText = `position:fixed;left:0;top:0;width:${w}px;height:5000px;border:0;opacity:0;pointer-events:none`;
  f.src = path; document.body.appendChild(f);
  await new Promise(r => f.onload = r);
  await new Promise(r => setTimeout(r, 200));
  return f;
};
for (const w of [360, 767, 768, 1024]) {
  const f = await open('/assets', w);
  const d = f.contentDocument, win = f.contentWindow;
  // 横スクロール: d.documentElement.scrollWidth <= d.documentElement.clientWidth
  // 列と間隔: 各カードの getBoundingClientRect() の left / top / right / bottom の差
  // 色・文字の大きさ: win.getComputedStyle(要素).color / fontSize
  f.remove();
}
```

- 画面幅の境目（例：767px と 768px）は、**両側の幅で**測る。
- ログインが必要な画面は、先にログインしたタブで開く（同じ Cookie が使われる）。
- 入力エラーなど POST の結果の画面は、`fetch` で POST して返った HTML を、iframe に `document.write` して測れる（相対パスの読み込みには `<base>` が要る）。見た目の確認はスクリーンショットも併用する。
- 計測の結果は、`node "<scripts>/review.js" verify <ID> pass|fail --note "…"` で 1 項目ずつ記録する。
