# audit-kit — 作成済みアプリの検査キット

Claude Code で作ったアプリが、**要望書の要求を満たしているか**、**コードに不具合がないか**を、段階ごとに確かめて少しずつ直すための道具です。ai-dev のプラグインとは独立していて、依存はありません（Node だけ）。

## 使い方

```
node audit-kit/install.js <検査したいアプリのフォルダ>
cd <アプリのフォルダ>
claude
> /audit
```

アプリ側に置かれるのは3つだけです。

| 置き場所 | 中身 |
| --- | --- |
| `.audit/bin/audit.js` | 段階の進行・判定・指摘の記録をするコマンド |
| `.claude/skills/audit/SKILL.md` | `/audit`（進行役の手順） |
| `.claude/agents/audit-reviewer.md` | 読み取り専用のレビュアー |

検査の記録は `.audit/state.json`（と最後に `.audit/report.md`）。`install.js` を再実行してもこの記録は上書きしません。

要望書は、`specs/*/request.md`・`request.md`・`要望書.md`・`docs/request.md` から自動で探します。見つからない／複数あるときは `--request <パス>` で選びます。

## 段階

各段階で「確かめる → その段階の指摘を直す（コミット）→ 閉じる」を行い、**最後にまとめて直すことはしません**。

| 段階 | やること | 閉じる条件（`audit.js stage done` が確かめる） |
| --- | --- | --- |
| intake | 要望書を要求（want／out／note）に分けて登録 | want が1件以上 |
| requirements | 要求ごとにコードを読んで判定（met／partial／missing／unclear） | すべて判定済み・unclear なし・high/medium の指摘が未対応でない |
| mechanical | 構文・テスト・lint を実際に動かす | 最新のコミットで check が通る |
| bugs | 5〜8ファイルのまとまりごとにレビューし、そのつど直す | レビュー対象の全ファイルがレビュー済み |
| final | 全体の check をやり直し、要求の判定を更新 | check が通る・partial/missing が残っていない |

## 守らせていること

- `met` / `ok` は根拠（`file:行`）がないと記録できない。
- `finding fix` は、直した内容をコミットしてからでないと記録できない。
- 先送り（`defer`）は理由が必須。
- サブエージェントの指摘は、進行役が該当行を開いて確かめてから登録する。

## 対象外

- 画面の見た目・操作感の確認（コードとテストで確かめられる範囲だけ）
- テストファイル自体のレビュー（`tests/`・`*.test.*` はレビュー対象から外している）
- `specs/`・`docs/`・`node_modules/` など、アプリの本体ではないもの
