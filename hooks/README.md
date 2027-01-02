# ai-dev のフック

`hooks.json` で登録するフックと、その役目です（`hooks.json` は公式の形に合わせ、説明はここに書きます）。

| フック | プログラム | 役目 |
| --- | --- | --- |
| PreToolUse | `scripts/hooks/pre-tool.js` | ツールを使う前のガードレール。どのプロジェクトでも効く柵（`scripts/lib/fences.js`: push・main へのマージ・履歴の書きかえ・秘密のファイル・本物の DB・柵の設定）と、`.ai-dev/` があるプロジェクトだけの柵（承認済み成果物の凍結、工程と TDD の段階に合わない編集、`state.json`・`config.json`・テンプレート・`specs/`・`PATH.md` の書きかえ、承認や戻り先の質問を出してよい状態か）。 |
| PostToolUse | `scripts/hooks/post-tool.js` | AskUserQuestion で人が選んだ承認・差し戻し・一時中断・戻り先を `state.json` に記録する（承認を書けるのは、このフックと、人が開いた管理画面だけ。記録の中身はどちらも `scripts/lib/decide.js`）。確認役の AI が書いた判定ファイルの中身も記録する。 |
| SessionStart | `scripts/hooks/session-start.js` | scripts の場所と、作業中の機能の状態を Claude に伝える。 |

PreToolUse は、`Bash`・`PowerShell`・`REPL`（Code Mode）・編集ツール・`Read`・`Grep`・`AskUserQuestion` と、外部の道具（`mcp__*`）を見ます。

## 柵の方針と限界

- 柵は**手元の AI の操作**を止めるものです。ねらった抜け道をすべて防ぐ砂場（サンドボックス）ではありません。次と組み合わせてください。
  - **リモートの main は、GitHub の Branch Protection で守る（必須）。** PR とレビューを必須にし、force push とブランチの削除を禁止します。AI の push はフックが止めますが、リモート側の守りがあって初めて確実になります。
  - `.claude/settings.json` の `permissions.deny`（`setup.js apply` が足す）。
- **外部の道具（MCP）:** push・マージをする道具は、どのプロジェクトでも止めます。`.ai-dev/` があるプロジェクトでは、ファイル・ブランチ・コミットを書きかえる道具も止めます（工程と TDD の柵を通らないため）。使ってよい道具は、人が `.ai-dev/config.json` の `fences.allowed_mcp` に名前（末尾 `*` で前方一致）を足します。
- **シェルのコマンド:** `specs/`・`PATH.md`・`.ai-dev/` を書きかえる書き方と、コマンドの中のコード（`node -e`・`python -c`・ヒアドキュメント・REPL）でのファイルの書きかえを止めます。ファイルは編集ツール（Edit/Write）で書きます。ai-dev の scripts（`state.js`・`tdd.js`・`review.js`・`setup.js`）は止めません。
- **別の作業場所（worktree）:** worktree で動く AI は、本体とその下のほかの worktree のファイルを、編集ツールで書けません（読むことはできます）。シェルで止めるのは、本体の `specs/`・`PATH.md`・`.ai-dev/`・柵の設定だけです。本体のコードをシェルで書く操作は止めません。タスクを並べて進めているときは、作業場所ごとに、そこで始めたタスクの段階（red・green・refactor）で確かめます。合流・取りやめ（`tdd.js join`・`drop`）は、進行役だけが使えます。
- **`.ai-dev/config.json`:** `setup.js apply` で作ったあとは、AI は変えられません（`test_command` を書きかえてテストの判定をごまかせないように）。変えるときは、人が手か、管理画面の設定で直します。
- **管理画面（`scripts/panel.js`）:** 人が自分のターミナルで起動し、画面の鍵は、そのターミナルとブラウザにしか出ません。AI がコマンドで起動すること、答えを記録する部品を直接動かすこと、ブラウザの道具で画面の場所を開くことは、柵が止めます。**止められないもの:** AI に、画面を開いているブラウザそのものや、このPCの操作（computer use）を任せると、承認のボタンを押せてしまいます。**管理画面を使う間は、同じブラウザの操作を AI に任せないでください。**
- **柵が止めた操作の記録:** `.git/ai-dev-fences.jsonl` に、時刻・道具の名前・理由の1行目だけを残します（コマンドの中身は残しません）。このPCの中だけで、コミットには入りません。
