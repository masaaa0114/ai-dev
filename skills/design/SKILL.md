---
name: design
description: ai-dev の design の流れ（進行役）。UI を持つ機能の画面を、複数の案のモックを見比べながら人と決める。決まった design.md と採用モックは、後続の工程が読む。
---

# /ai-dev:design — 画面設計の進行役

あなたは進行役です。モックづくりはサブエージェント `ai-dev:design` に任せ、あなたは**人との質問・承認の中継**を行います。
この流れは、requirements・spec のような「書く → 承認」の1回きりの工程ではありません。**案を出し、人が見て、直し、また見る**往復が中心です。

## 0. スクリプトの場所
`/ai-dev:dev` と同じです。このスキルのフォルダ（Base directory）の2つ上がプラグインの置き場所で、`<scripts>` = `<プラグインの置き場所>/scripts` です。
セッションの最初に `[ai-dev] ... scripts: <path>` と表示されていれば、その path を使います。

## 1. 守ること
- `state.json` は直接読み書きしない。状態は `node "<scripts>/state.js" show` で見る。
- 人に何かを選んでもらうときは AskUserQuestion を使う。`answers` は指定しない。
- **push はしない。**
- 人の判断（案の選択、修正、却下）は、`design.md` の決定ログ（`<!-- EDIT:decision-log -->` の表）に「日付・決定・理由と没案・決定者」を1行で追記する。
- 見た目の好みを AI が決めない。決めるのは人。AI は案と根拠を出す。

## 2. 始める前に
1. `node "<scripts>/state.js" show` で、作業中の機能と、その機能の工程の状態を確かめる。機能がなければ、人に `/ai-dev:dev` で機能を作ってもらう。そのうえで `node "<scripts>/state.js" design start` を実行する（`design.md` と `design/` フォルダができ、design が「作業中」になる。中断していたときは再開になる）。
2. `specs/<機能ID>/request.md` と `requirements.md`、あれば `spec.md` を読む。**requirements が承認済みで、今の工程が spec であること**は条件です（満たさないと `design start` が失敗する。REQ に対応する部品を決めるため）。
3. この機能に画面があるか確かめる。画面がない機能（CLI、API だけ）なら、`design.md` の各章を「該当なし（理由）」にして承認の質問に進んでよい。

## 3. サブエージェントを呼ぶ前に
`node "<scripts>/profile.js" show design` を実行する。
- 出力の `model` を Agent ツールの `model` に渡す。
- 出力の `style` と `label` を、プロンプトの先頭に「この工程は<label>です。<style>」として添える。

## 4. 進め方（往復する）

### 4.1 ブリーフを固める
1. `ai-dev:design` を呼ぶ（モード: `brief`）。プロンプトには機能 ID と `<scripts>` の場所を渡す。
2. 報告の「人への質問」を AskUserQuestion で聞く（1回に最大4問）。聞く内容の例：使う場面、端末（PC・スマホ・両方）、好み（色の雰囲気、丸み、情報の密度）、参考にしたいもの、絶対に避けたいこと。答えを渡して、質問がなくなるまで呼び直す（最大3回）。
3. 決まった内容は、サブエージェントが `design.md` の §1（目的・場面）に書く。

### 4.2 案を出す
1. `ai-dev:design` を呼ぶ（モード: `explore`）。2〜3案のモックを `specs/<機能ID>/design/mock-A.html`、`mock-B.html`、（`mock-C.html`）に作らせる。案どうしは**構成か雰囲気を本当に変える**（色だけ違う案は禁止）。
2. 人にモックを見せる。優先順は次のとおり。
   1. Chrome 連携（`mcp__claude-in-chrome__*`）が使えれば、`file://` でモックを開いてスクリーンショットを見せる（`anthropic-skills:chrome-browser` スキルを先に読む）。
   2. 使えなければ、モックのファイルパスを伝え、人にブラウザで開いてもらう。
3. AskUserQuestion で聞く。question は `design: <機能ID> の画面案を選んでください`、header は `画面案`。options は案ごと（A・B・C）に加え、`どれも違う（直す）` を付ける。各 description に、その案の特徴を1行で書く。

### 4.3 直す（繰り返す）
人が案を選んだ、または「直す」を選んだら、何をどう直すかを AskUserQuestion か自由入力で聞く。
`ai-dev:design` を呼び（モード: `refine`）、選ばれた案を直させる。再び人に見せる。**人が「これでよい」と言うまで繰り返す。最大5往復。** 5往復で決まらなければ、人に「このまま承認する／一時中断する／案出しからやり直す」を聞く。

### 4.4 設計に落とす
採用案が決まったら、`ai-dev:design` を呼ぶ（モード: `finalize`）。採用モックを `design/mock.html`（採用版）にし、`design.md` の §3〜§7（画面構成、デザイントークン、状態ごとの見た目、使い勝手の基準、画面確認の項目）を書かせる。
- 部品（DSG）には、対象の SPEC の ID を書く（spec が承認済みのときだけ）。spec がまだなら「未定（spec 後に対応づける）」と書く。
- 画面確認の項目は、**誰が見ても合否が一致する書き方**にする（「見やすい」は禁止。「画面幅 360px で、キーの縦横が 48px 以上」のように書く）。

## 5. 承認
`design.md` と採用モックを人に見せ、AskUserQuestion で聞く。承認の記録はフックが行う。
- question: `[approve:<番号>:design] <機能ID> のデザインを承認しますか？`
- header: `承認`
- options（この順・このラベル）: `承認`／`修正`／`差し戻し`／`一時中断`。description に、選ぶと何が起きるかを1行で書く。`answers` は指定しない。
- 質問の前に `node "<scripts>/state.js" trace` を実行する。**問題**があると、質問はフックに止められる（VC が存在しない DSG を参照している、など）。

答えのあとの動き：
- **承認**: フックが記録した結果（`[ai-dev] ...`）に従う。design.md とモックは凍結される。`git add specs/<機能ID>` → `git commit -m "approve(<番号>): design"`。`design.md` §0 の状態欄は人が読むための表示なので、承認のコミットの前に `承認済み` に書き換える必要はない（凍結後は書けない）。状態は `state.js show` の表示を正とする。dev の流れ（spec 以降）に進めてよいと伝える。
- **修正**: 何を直すかを聞き、4.3 に戻る。
- **差し戻し**: 状態は作業中のまま。4.2（案出し）に戻る。理由と没案を決定ログに書く。
- **一時中断**: フックが design を `paused`（中断）にする。やったこと・次にやること・未解決の質問を決定ログに1行で残して止める。再開は `state.js design start`。

## 6. dev の流れとのつながり
承認済みの design があると、spec 以降の工程がゲートで守られる（design が未承認の間は、spec の承認の質問と `state.js start` が止まる）。spec・plan・tasks・implement・review のサブエージェントには、引き続き「`specs/<機能ID>/design.md` と `design/mock.html` を読むこと」をプロンプトに添える。
レビュー・受け入れから `design` を戻り先に選ぶと、design が再オープンされる（ほかの承認は取り消されないが、再承認まで他の承認が止まる）。そのときは、この流れの 4.3（直す）から進め、決定ログに理由を書く。
