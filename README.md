# ai-dev

要望書から受け入れまでの開発の工程を、人の承認を挟みながら案内する Claude Code プラグインです（v0.1.0）。

**人が決め、AI が作り、機械が守る。**

| だれが | すること |
| --- | --- |
| 人 | 要望を書く。要望・仕様・受け入れを承認する。高リスクの変更（ログイン・お金・秘密情報・DB の形など）を承認する。push とマージをする |
| AI | 仕様・計画・タスク・テスト・コードを作る。作った AI とは別の AI が、計画と実装を確かめる |
| 機械 | テストを動かして合否を決める。承認を記録する。承認済みの文書の書きかえ、AI の push、秘密のファイルの読み取りなどを止める |

```text
要望 → 要件定義 → 仕様 → 実装計画 → タスク分け → 実装（TDD）→ レビュー → 受け入れ → PR
 人              人     高リスクは人                        高リスクは人   人      push とマージは人
```

## 前提環境

- [Claude Code](https://claude.com/claude-code)
- Node.js（v24 で確認。`npm test` には v21 以上が必要）。追加のパッケージは要りません
- git（使う側のプロジェクトは、git のリポジトリにしておきます）
- GitHub CLI（`gh`）。PR を作るときに使います。最初に 1 回、人が `gh auth login` をします

## インストール

1. このリポジトリを手元に置きます。

   ```sh
   git clone https://github.com/masaaa0114/ai-dev.git
   ```

2. 使いたいプロジェクトのフォルダで、プラグインの場所を指定して Claude Code を始めます（指定は、そのセッションだけに効きます）。

   ```sh
   claude --plugin-dir <ai-dev を置いた場所>
   ```

プラグインを読み込んでいる間は、準備をしていないプロジェクトでも、push や秘密のファイルを守る共通の柵が効きます。

## 使い方

### 1. 準備する（プロジェクトごとに 1 回）

`/ai-dev:dev` を実行すると、準備をするかを聞かれ、設定の案を確かめてから進めます。自分で行うときは、プロジェクトのフォルダで次を実行します。

```sh
node <ai-dev を置いた場所>/scripts/setup.js detect
node <ai-dev を置いた場所>/scripts/setup.js apply --set test_command="npm test"
```

`detect` は案を表示するだけです。`apply` は `.ai-dev/`・`specs/`・`docs/` などを作ります。できたファイルを確かめて、コミットしてください。テストのコマンド（`test_command`）が空のままだと、実装に進めません。

### 2. 機能を作る: `/ai-dev:dev`

要望を聞かれるので答えます。あとは、承認の質問に「承認／修正／差し戻し／一時中断」で答えながら進みます。中断したときも、同じ命令で続きから始められます。

要望書の見本は [examples/calculator/request.md](examples/calculator/request.md) です。「シンプル」「など」のようなあいまいな言葉は、意味を決めるまで先へ進めません。

### 3. 画面を決める: `/ai-dev:ui`（画面がある機能だけ）

要件定義が終わり、仕様を書く前に使います。複数の案のモックを見比べて決めます。

## 運用で必ず行う設定

柵が止めるのは、手元の AI の操作です。すべての抜け道をふさぐものではないので、次の 3 つは人が行います。

1. **GitHub の Branch Protection で `main` を守る。** PR とレビューを必須にし、force push とブランチの削除を禁止します。
2. **`.ai-dev/config.json` は人が手で直す。** テストのコマンドやカバレッジの基準を AI がゆるめられないように、準備のあとは AI からは変えられません。
3. **使ってよい外部の道具（MCP）だけを `allowed_mcp` に足す。** push・マージと、ファイルやブランチを書きかえる道具は、はじめから止めています。許した道具は工程や TDD の確認を通らないので、必要なものだけにします。末尾の `*` は前方一致です。

   ```json
   { "fences": { "allowed_mcp": ["mcp__filesystem__write_file"] } }
   ```

   `.ai-dev/config.json` に `fences` の項目として足します（ほかの項目は残します）。

## テスト

```sh
npm test
```

一時フォルダに git のリポジトリを作って動かすので、2 分ほどかかります。1 ファイルだけなら `node --test tests/fences.test.js` のように指定します。

GitHub では、PR と `main` への push のたびに、同じテストが Windows と Linux で動きます（`.github/workflows/test.yml`）。

## 文書

| 文書 | 内容 |
| --- | --- |
| [AI駆動開発プラグインの説明.html](AI駆動開発プラグインの説明.html) | 人向けの図解（ブラウザで開く） |
| [docs/spec-overview.md](docs/spec-overview.md) | プラグインの仕様（命令・工程・柵） |
| [docs/dev-process.md](docs/dev-process.md) | 開発の作法、人と AI の役割分担、できていることと、これから足すこと |
| [hooks/README.md](hooks/README.md) | フックの役目と、柵の限界 |
| [docs/test-spec.md](docs/test-spec.md)・[docs/test-cases.md](docs/test-cases.md) | テストの仕様とケース |
