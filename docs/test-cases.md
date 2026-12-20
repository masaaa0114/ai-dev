# テストケース一覧（C1 カバレッジの不足分）

作成日: 2026-12-15 ／ 対象: `scripts/` の全ファイル（作業フォルダの未コミットの変更を含む）
この文書はテストケースだけ。テストコードはまだない。
コードの分かれ道をもとにした一覧なので、コードのことばで書いている。設計書との突き合わせと、日本語の操作・値の種類は [test-spec.md](test-spec.md) にある。

**この一覧は、下の 3 件を直す前に測ったもの。** C1 の数と「対象分岐」の行番号は、直したあとのコードとは少しずれる。直したもの: PRE-21・FEN-25（worktree）、TDD-08（コミットの失敗）、「承認しない」の読み取り。テストは `tests/approval-worktree-commit.test.js`。
そのあと、PRE-17・PRE-19（害のないリダイレクト）も直した（2026-12-20）。テストは `tests/harmless-redirect.test.js`。

**（済）** の付いたケースは、自動テストがある（SES は `tests/session-start.test.js`、SET は `tests/setup-detect.test.js`、STA は `tests/advance-fix.test.js`、TDD-14 と、機能の番号の上限は `tests/limits.test.js`）。1 章の数は、これらを足す前のもの。

## 1. 今の状態

既存のテストは 183 件すべて合格。C1（分岐）は **76.4%（1680 / 2199）**で、未到達の分岐は 519。

| 対象 | C1 | 到達 / 全体 | ケースの章 |
| --- | --- | --- | --- |
| hooks/pre-tool.js | 80.5% | 223 / 277 | 3.1 |
| hooks/post-tool.js | 80.7% | 159 / 197 | 3.2 |
| hooks/session-start.js | 0.0% | 0 / 7 | 3.3 |
| lib/fences.js | 86.5% | 275 / 318 | 3.4 |
| lib/common.js | 83.0% | 78 / 94 | 3.5 |
| lib/amend.js・hookio.js・lock.js・profile.js・verdict.js | 62.5〜91.7% | 71 / 85 | 3.6 |
| lib/review.js | 72.4% | 186 / 257 | 3.7 |
| lib/risk.js | 71.1% | 27 / 38 | 3.8 |
| lib/tdd.js | 75.3% | 70 / 93 | 3.9 |
| lib/trace.js | 93.3% | 126 / 135 | 3.10 |
| state.js | 67.5% | 224 / 332 | 3.11 |
| tdd.js | 74.6% | 159 / 213 | 3.12 |
| setup.js | 50.9% | 59 / 116 | 3.13 |
| profile.js・review.js | 36.4%・73.1% | 23 / 37 | 3.14 |

**数え方**: `if` と `?:` の真・偽、`&&` `||` `??` の各項、既定引数、`catch` を、それぞれ 1 分岐と数える。子プロセスで動いた分も合算する。
`node --test --experimental-test-coverage` の分岐の値（68.7%）は使わない。子プロセスの結果をうまく合算できず、`else` のない `if` の偽も数えないため。

## 2. 読み方

- **対象分岐**: 行番号＋種類。`15真`＝15 行目の条件が真、`15偽`＝偽、`15項`＝その行の `||` や `&&` の未到達の項、`43例外`＝catch。行番号は作成日の時点のもの。
- **動かし方**: フック（3.1〜3.3）は標準入力に JSON を渡す子プロセス、CLI（3.11〜3.14）は子プロセス、`lib/` は `require` して直接呼ぶ。プロジェクトは `tests/helpers.js` の一時フォルダを使う。
- **★**: 今のコードでは失敗するはずのケース。期待結果は、文書とコメントに書かれた意図に合わせてある（5 章）。
- 「状態を直接作る」は、テストの中で `state.json` を書きかえて前提を作ること。

## 3. テストケース

### 3.1 hooks/pre-tool.js

| ID | 条件・操作 | 期待結果 | 対象分岐 |
| --- | --- | --- | --- |
| PRE-01 | `.ai-dev/` がなく、`CLAUDE_PROJECT_DIR` もない。`cwd` だけ渡して `git push` | 止まる | 31項 |
| PRE-02 | PRE-01 で `cwd` も渡さない（プロセスの場所を使う） | 止まる | 31項 |
| PRE-03 | 準備済みのプロジェクトで、`Edit`・`Bash` を `tool_input` なしで呼ぶ | どちらも止めない。エラーの記録も残らない | 36項 38項 41項 46項 168真 |
| PRE-04 | `NotebookEdit` を `notebook_path: src/a.ipynb` で呼ぶ（要望書の工程） | 工程の外なので止まる | 167項 |
| PRE-05 | `AskUserQuestion` で `questions` がない／`question` の文がない質問だけ／印のない普通の質問 | どれも止めない | 65項 66項 67項 68真 |
| PRE-06 | `[rewind:999]`（ない機能）の質問 | 「機能 999 は state.json にありません」で止まる | 79真 |
| PRE-07 | `[approve:999:request]` の質問 | 同じ理由で止まる | 86真 |
| PRE-08 | requirements を `advance` し、spec を作業中にして `[approve:001:spec]` | 質問を出せる | 101真 103真 104偽 |
| PRE-09 | PRE-08 で requirements.md の見出しを壊す | `requirements.md` の LOCK の理由で止まる | 104真 |
| PRE-10 | PRE-08 で requirements.md を消す | トレースのリンク切れで止まる（承認は求められない） | 103偽 |
| PRE-11 | 作業中の工程の成果物（request.md）を消して承認の質問 | 「成果物 … がありません」で止まる | 108真 |
| PRE-12 | 受け入れの工程で acceptance.md を消して承認の質問 | 「acceptance.md がありません」で止まる | 124真 |
| PRE-13 | 状態を直接作る: implement・作業中で `tdd` がない／空。承認の質問 | どちらも「TDD の記録がありません」で止まる | 128真 |
| PRE-14 | UI設計が作業中で ui.md を消し、`[approve:001:ui]` | 「成果物 … がありません」で止まる | 141真 |
| PRE-15 | UI設計が作業中で ui.md の見出しを壊し、`[approve:001:ui]` | LOCK の理由で止まる | 143真 |
| PRE-16 | `cd specs/001-login && touch plan-verdict.md`／`cat specs/001-login/plan-verdict.md` | 前者は「確認する AI だけが書けます」で止まる。後者は止めない | 157真 157項 |
| PRE-17（済） | `cat specs/001-login/plan-verdict.md 2>/dev/null`（読むだけ） | 止めない | 157真 |
| PRE-18 | `ls .ai-dev/templates` | 止めない | 161項 |
| PRE-19（済） | `ls .ai-dev/templates 2>/dev/null`（読むだけ） | 止めない | 161真 |
| PRE-20 | worktree（`.claude/worktrees/w1`、`.ai-dev/config.json` だけある）を `cwd` にして、本体の `state.json` を `Write` | 「state.json を直接編集しないでください」で止まる | 173真 |
| PRE-21（済） | PRE-20 の場所から、本体の `.ai-dev/config.json`・`.ai-dev/templates/spec.md`・`specs/001-login/request.md`・`trace.md` を `Write` | 4 つとも止まる（本体の中で書くときと同じ） | － |
| PRE-22 | ない機能の `specs/999-none/spec.md` を `Write` | 「state.json にありません」で止まる | 191真 |
| PRE-23 | ない機能の `specs/999-none/ui.md` を `Write` | 同じ理由で止まる | 209真 |
| PRE-24 | 作業中の request.md に、`old_string` が本文にない `Edit` | 止めない（ツール自身が失敗する） | 201真 266真 |
| PRE-25 | UI設計が作業中の ui.md に、`old_string` が本文にない `Edit` | 止めない | 216真 |
| PRE-26 | 作業中の request.md を消してから `Edit` | 止めない | 260真 |
| PRE-27 | request.md を `notebook_path` にして `NotebookEdit` | 止めない（ツール自身が失敗する） | 259真 259項 |
| PRE-28 | request.md に `content` なしの `Write` | 空の内容とみなし、LOCK の理由で止まる | 258項 |
| PRE-29 | request.md に `MultiEdit`: (a) EDIT の中だけを 2 か所 (b) 片方が見出し | (a) 止めない (b) LOCK の理由で止まる | 262偽 262項 |
| PRE-30 | request.md に `edits` のない `MultiEdit` | 止めない | 262項 |
| PRE-31 | request.md に (a) `old_string` のない `Edit` (b) `new_string` がなく、EDIT の中の文を消す `Edit` (c) (b) で見出しを消す | (a)(b) 止めない (c) 止まる | 264項 265項 |
| PRE-32 | EDIT の中と見出しの両方にある語を `replace_all: true` で置きかえる | 見出しも変わるので止まる | 267真 |
| PRE-33 | `.ai-dev/templates/request.md` を消してから request.md の見出しを `Edit` | LOCK の確認を飛ばし、止めない | 278真 |
| PRE-34 | 状態を直接作る: `phase: "unknown"`。src/a.js を `Write` | 工程名をそのまま出して止まる | 235項 |
| PRE-35 | 状態を直接作る: implement・作業中で `tdd` がない。src/a.js を `Write` | 「TDD の記録がありません」で止まる | 237真 |
| PRE-36 | red のタスクを tasks.md の表から消し、(a) tests/a.test.js (b) src/a.js を `Write` | (a) 止めない (b) 止まる。例外は起きない | 243偽 |

### 3.2 hooks/post-tool.js

| ID | 条件・操作 | 期待結果 | 対象分岐 |
| --- | --- | --- | --- |
| POST-01 | `agent_id` つきで `[approve:001:request]` に「承認」 | state.json は変わらない | 15真 |
| POST-02 | `.ai-dev/` のないプロジェクトで承認の答え | 何も出さず終了コード 0 | 17真 |
| POST-03 | `AskUserQuestion` で `tool_input` がない | state.json は変わらない | 19項 23項 52項 |
| POST-04 | `question` がなく、`header` の名前で答えが返る | 印がないので記録しない | 26項 31項 36項 37真 |
| POST-05 | state.json を壊して承認の答え | 終了コード 0。`.ai-dev/hook-errors.log` に記録が残り、state.json は上書きされない | 43例外 |
| POST-06 | `tool_response.content` が `[{type:"text", text:"\"質問\"=\"承認\""}, null, {type:"image"}]` | 「承認」を記録する | 66真 66偽 66項 |
| POST-07 | `answers` は「修正」、文章は同じ質問に「承認」 | `answers` が優先され、承認されない | 71偽 |
| POST-08 | 答えが `{label:"承認"}`。対照として `{label: 1}` | 前者は承認を記録。後者は何も記録しない | 83真 83項 |
| POST-09 | `agent_id` なし（進行役）で plan-verdict.md を `Write` | `verdicts` に記録しない | 90真 |
| POST-10 | 確認役でないエージェントが spec.md を `Write`／`tool_input` がない | どちらも `verdicts` に記録しない | 93偽 93項 |
| POST-11 | state.json を壊し、確認役が plan-verdict.md を `Write` | 終了コード 0。`hook-errors.log` に記録が残る | 94例外 |
| POST-12 | ない機能 `[approve:999:request]` に「承認」 | 「見つからないため、記録しませんでした」。ほかの機能は変わらない | 102真 |
| POST-13 | 状態を直接作る: implement で `tdd` がない。「承認」 | 「記録なし」と出て、工程も履歴も変わらない | 109項 111項 |
| POST-14 | 状態を直接作る: request が `approved` に入ったまま作業中。「承認」 | `approved` に重複して入らない | 128偽 |
| POST-15 | 最初の工程（request）で「差し戻し」 | request のまま作業中。承認は空 | 142項 |
| POST-16 | ない機能 `[retry:999]` に「続ける」 | 「止まっているタスクはありません」 | 170項 171真 |
| POST-17 | 3 回失敗で止まったタスクに「一時中断」 | `stuck` は true のまま。履歴に `retry` が残る | 173真 |
| POST-18 | UI設計を始めていない機能で `[approve:001:ui]` に「承認」 | 「流れが始まっていない」。`ui` は作られない | 181真 |
| POST-19 | 状態を直接作る: 工程が request で `ui` が作業中。「承認」 | `ui.status` は approved。trace.md は作らない | 189偽 190偽 |
| POST-20 | UI設計の質問に「わからない」 | `ui.status` は変わらず、履歴は `other` | 197偽 |
| POST-21 | ない機能 `[rewind:999]` に「tasks」 | 「見つからないため、記録しませんでした」 | 205真 |
| POST-22 | 差し戻しの直後でない機能の `[rewind:001]` に「tasks」 | 記録せず、工程も承認も変わらない | 206真 |
| POST-23 | UI設計を承認済みの機能をレビューから差し戻し、戻り先に「design」 | 改名前の名前として受け付け、`ui` を作業中に戻す。工程は implement のまま | 208真 |
| POST-24 | 戻り先に「よく分からない」 | 状態を変えず、`rewind_pending` が残る | 209真 |

### 3.3 hooks/session-start.js

| ID | 条件・操作 | 期待結果 | 対象分岐 |
| --- | --- | --- | --- |
| SES-01（済） | `.ai-dev/` のないプロジェクト | 何も出さず終了コード 0 | 9真 |
| SES-02（済） | 準備済みで、機能がない | scripts の場所だけを知らせる | 9偽 14項 15偽 |
| SES-03（済） | 作業中の機能がある | 機能 ID・工程・状態・`/ai-dev:dev` を知らせる | 14項 15真 |
| SES-04（済） | state.json が壊れている | 終了コード 0。`hook-errors.log` に記録が残る | 19例外 |

### 3.4 lib/fences.js

| ID | 条件・操作 | 期待結果 | 対象分岐 |
| --- | --- | --- | --- |
| FEN-01 | `ls /`（区切りだけの語） | 止めない | 64偽 |
| FEN-02 | `process.platform` を `linux` に置きかえ、`.claude/settings.json`・`src/a.js` を `Edit` | 前者は止まる。後者は止めない | 136偽 |
| FEN-03 | `USERPROFILE` をなくし `HOME` を一時フォルダにして、`$HOME/.claude/settings.json` を `Write` | 止まる | 140項 141真 141項 |
| FEN-04 | `USERPROFILE` を一時フォルダにして、`.claude/settings.local.json`・`.claude/memo.md` を `Write` | 前者は止まる。後者は止めない | 141真 141項 |
| FEN-05 | git のリポジトリでない場所で `git merge feature/x` | ブランチが分からないので止まる | 233真 |
| FEN-06 | 1024 文字より長い語: `echo <1100文字>/x`、`echo x > <1100文字>/x` | 例外にならず、止めない | 247真 267項 |
| FEN-07 | ジャンクション `conf` → フォルダ `.env.local`。`cat ./conf` | 秘密のファイルとして止まる（ジャンクションは管理者権限なしで作れる） | 250真 |
| FEN-08 | ジャンクション `ad` → `.ai-dev`。`rm ad/state.json` | state.json の理由で止まる | 313真 |
| FEN-09 | 準備済みのプロジェクトで `rm -rf .`・`rm -rf ..`・`rm -rf "<本体の絶対パス>"` | すべて止まる | 323偽 325項 |
| FEN-10 | 準備済みのプロジェクトで `rm -rf ./src`・`rm -rf -- -a.b`・`rm -rf Z:/x.d`（別のドライブ） | 止めない | 323偽 323項 325項 |
| FEN-11 | `Bash`・`PowerShell` を `command` なしで呼ぶ | 止めない | 351項 |
| FEN-12 | 最後が `\` で終わるコマンド `echo a\` | 例外にならず、止めない | 374項 |
| FEN-13 | 秘密のファイルが未追跡である。(a) `git add -v memo.txt` (b) `git add -v .` | (a) 止めない (b) 止まる | 403真 |
| FEN-14 | `PATH` から git を外して `git add memo.txt` | 調べられないので止まる（エラーの理由） | 411真 |
| FEN-15 | git のリポジトリでない場所で `git commit -m x` | 止めない | 412真 |
| FEN-16 | `git mv` のあとに `git commit -m x`: (a) `a.txt`→`b.txt` (b) `a.txt`→`.env` | (a) 止めない (b) 止まる | 419真 |
| FEN-17 | 追跡済みの `.env` を変えて、(a) `git commit -am x` (b) `git commit -m x`（ステージなし） | (a) 止まる (b) 止めない | 423真 423項 |
| FEN-18 | `run.sh` に `echo ok` を `Write` | 止めない | 448偽 |
| FEN-19 | `run.sh` に `git push` を入れる: `NotebookEdit` の `new_source`／`Edit` の `new_string`／`MultiEdit` の `edits[1]` | 3 つとも「スクリプトの中に」の理由で止まる | 466偽 467真 467偽 468真 468偽 469真 469項 |
| FEN-20 | `run.sh` に (a) `new_string` のない `edits` (b) 中身が何もない `Edit` | 止めない | 469項 469偽 |
| FEN-21 | 短い名前の MCP の道具 `mcp__merge`／`mcp__list` | 前者は止まる。後者は止めない | 495項 |
| FEN-22 | `REPL` の `command` に `git push`／どの欄もなく `{"x":"git push"}` | どちらも止まる | 502偽 503項 |
| FEN-23 | `Read`・`REPL` を `tool_input` なしで呼ぶ | 例外にならず、止めない | 513項 |
| FEN-24 | `cwd` なしの入力で `check()` を呼び、`cat .env`・`ls` | プロジェクトの場所を起点に見る。前者は止まり、後者は止めない | 514偽 |
| FEN-25（済） | worktree を `cwd` にして `echo x > <本体>/specs/001-login/request.md` | 止まる（PRE-21 のシェル版） | － |

### 3.5 lib/common.js

| ID | 条件・操作 | 期待結果 | 対象分岐 |
| --- | --- | --- | --- |
| COM-01 | `features` のない state.json（`{"version":1}`）を `loadState` | 例外にならない | 49項 |
| COM-02 | `fromMsys(null)`・`fromMsys(undefined)` | 空文字 | 59真 |
| COM-03 | `process.platform` を `linux` に置きかえる: `fromMsys("/c/dev")`・`norm("A")` | `/c/dev` のまま。大文字を残す | 60真 190偽 |
| COM-04 | 準備済みの場所に `chdir` して `findProjectRoot()` | その場所を返す | 95項 |
| COM-05 | state.json がなく、`CLAUDE_PROJECT_DIR` もない状態で `stateRoot(root)` | 渡した root を返す | 105真 |
| COM-06 | `writeAtomic`: `renameSync` が `ENOENT` を投げる | 再試行せずに例外。一時ファイルは残らない | 160真 |
| COM-07 | `writeAtomic`: `renameSync` が `EPERM` を 2 回投げてから成功 | 書きこみに成功する | － |
| COM-08 | `writeAtomic`: `renameSync` が `EPERM` を投げ続け、`unlinkSync` も失敗 | 21 回試し、置きかえのほうのエラーを投げる | 160真 163例外 |
| COM-09 | `prevPhase("request")`・`prevPhase("なし")`・`nextPhase("acceptance")` | すべて null | 184偽 |
| COM-10 | `phaseFileInfo(root, "specs/001-login/memo.md")` | null | 203真 |
| COM-11 | 知らない `approved`・`ui.status`・`phase` を入れて `saveState` | PATH.md に、その値がそのまま出る | 226項 227項 229項 |
| COM-12 | `resume_note` が `{}`（中身なし）の機能を `saveState` | 「やったこと: -」「次にやること: -」。未解決の質問の行はない | 234項 235偽 |

### 3.6 lib/ の小さいファイル（amend・hookio・lock・profile・verdict）

| ID | 対象 | 条件・操作 | 期待結果 | 対象分岐 |
| --- | --- | --- | --- | --- |
| AMD-01 | amend.js | `add` を `note`・`reason` なしで呼ぶ | 空のセルで 1 行足す | 13項 |
| AMD-02 | amend.js | 続けて 2 回 `add` | 見出しは 1 つ、記録は 2 行。`count` は 2 | 19真 |
| AMD-03 | amend.js | 最後に改行のない amendments.md に `add` | 前の行とつながらず、新しい行になる | 21偽 |
| HIO-01 | hookio.js | `logError(null, err)` | 何も書かず、例外にならない | 41真 |
| HIO-02 | hookio.js | `logError(root, "文字列")` | その文字列が記録される | 43偽 |
| HIO-03 | hookio.js | `.ai-dev/` のない root で `logError` | 例外にならない | 44例外 |
| LCK-01 | lock.js | 最後に行を足した文書／最後の行を消した文書を `checkLock` | どちらも NG。ない側は「(なし)」 | 33項 |
| PRL-01 | profile.js | `resolve(null, "spec")` | 既定値（安定型・sonnet） | 29項 |
| PRL-02 | profile.js | `model` のない型を割り当てる | 「型 … に model がありません」 | 39真 |
| VER-01 | verdict.js | `record` に空のパス／`specs/` の外のパス | false | 26項 31真 |
| VER-02 | verdict.js | `agent_type` なしで plan-verdict.md を記録 | false。`verdicts` は変わらない | 31真 31項 |
| VER-03 | verdict.js | plan.md がないまま、確認役が判定を書く。そのあと plan.md を作る | `verdict_basis` は null。`planBlocker` は「plan.md が変わっています」で止める | 35偽 |

### 3.7 lib/review.js

| ID | 条件・操作 | 期待結果 | 対象分岐 |
| --- | --- | --- | --- |
| REV-01 | requirements.md がない機能で `listAcs` | 空の配列 | 31真 |
| REV-02 | AC の表に「対象REQ」も「対応FR」もない | `req` が空で、ほかは読める | 25項 46偽 |
| REV-03 | AC の表に、ID が空の行・形の違う行・種別や REQ や確認方法が空の行 | 前の 2 つは除く。最後の行は自動テストの AC になる | 41真 41項 42項 46項 47項 |
| REV-04 | review.md の切り替えの表に、ID が空の行・AC でない行・理由が空の AC | AC の行だけが「人が確認」になる。理由は空 | 37偽 37項 |
| REV-05 | 画面確認の表に、ID や画面幅が空の行 | ID が空の行は除く。画面幅は空文字 | 62項 64項 |
| REV-06 | 画面確認の表の見出しに「ID」がない（1 列目は VC の ID） | 1 列目を ID として読む | 64偽 65偽 |
| REV-07 | 指摘の表に、ID が空の行・ID 以外がすべて空の行 | 前者は除く。後者は各欄が空文字で、未解決とみなす | 76項 79項 80項 81項 82項 83項 84項 |
| REV-08 | 指摘の表に「重大度」と「対象AC・SPEC」の列がない | 例外にならず、`severity`・`ref` は空文字 | 79偽 82偽 |
| REV-09 | git のリポジトリでない場所で `headSha`・`dirtyFiles` | null・空の配列 | 98偽 104偽 |
| REV-10 | `parseCoverage`: `TOTAL 85%` のあとに `Total tests: 5`／数値がない | 85／null | 113偽 |
| REV-11 | `runChecks`: コミットしていない変更がある | errors に変更の一覧 | 125真 |
| REV-12 | `runChecks`: `tdd` がない | errors に「TDD の記録がありません」 | 128項 129真 |
| REV-13 | `runChecks`: `history` がないタスク・refactor まで終えていないタスク | errors にタスクの ID と今の段階 | 132項 134真 |
| REV-14 | `runChecks`: 記録が red-waived → green → refactor | TDD の errors はない。warnings に「TDD の例外」 | 132真 177真 |
| REV-15 | `runChecks`: `test_command` が空 | errors に「test_command が空」 | 138真 |
| REV-16 | `runChecks`: テストのコマンドが 127 で終わる／作業の場所がなく起動できない | errors に「実行できませんでした」と、出力またはエラーの文 | 141真 141項 |
| REV-17 | `runChecks`: テストが終了コード 1 | errors に「テスト全体が通りません」と出力の最後 | 142真 |
| REV-18 | `runChecks`: lint が 0／1／127 で終わる | 0 は info。1 と 127 は errors | 147真 149真 149偽 149項 |
| REV-19 | `runChecks`: カバレッジのコマンドが 127／数値を出してから 1 で終わる | どちらも errors に「計測コマンドが失敗」 | 157真 158真 |
| REV-20 | `runChecks`: カバレッジのコマンドが何も出さず 0 で終わる | warnings に「読み取れませんでした」 | 157項 |
| REV-21 | `runChecks`: 未解決の minor と、解決済みの minor | 未解決のものだけが warnings に出る。errors には出ない | 172項 173真 |
| REV-22 | `renderChecksMd(id, null, r)` で `exceptions` がない | コミットは「不明」、例外の記録は「なし」 | 195項 214項 |
| REV-23 | 機械チェックのあとに、コミットせずに src を変えて `checkFresh` | 「コミットしていない変更があります」 | 248真 |
| REV-24 | 受け入れの途中で src を変えて、`acceptance` の承認 | 「受け入れの「承認」は記録できません」 | 270偽 |
| REV-25 | `acceptance_checks` がなく、人が確認する AC がある。`acceptance` の承認 | 「まだ結果がありません」と ID | 272項 |
| REV-26 | 機械チェックのあとに、review.md に未解決の blocker を足す。`review` の承認 | 「未解決の blocker」と ID。解決済みにすれば、この理由では止まらない | 280項 281真 |
| REV-27 | `recordVerify` に `maybe` | 「結果は pass か fail です」 | 298真 |
| REV-28 | `acceptance_checks` がない機能で、最初の `recordVerify`（pass、理由つき） | 記録が作られ、acceptance.md に「✓ 合格（日付）理由」 | 301項 318真 |
| REV-29 | `review_check`・`acceptance_checks` がない機能で `writeAcceptance` | コミットは「不明（-）」、結果は「問題あり」、AC は「✗」 | 308項 313項 324項 324偽 330偽 |
| REV-30 | `at` のない確認結果で `writeAcceptance` | 例外にならず、日付が空 | 317項 |
| REV-31 | テストのない自動テストの AC で `writeAcceptance` | ファイルは「なし」、結果は「✗」。`bad` に入る | 330項 330偽 |
| REV-32 | すべて「人が確認」の AC で `writeAcceptance` | 自動テストの表は空の 1 行だけ | 331偽 |
| REV-33 | 画面確認の項目と未解決の指摘がある機能で `writeAcceptance` | 両方の一覧が acceptance.md に出る | 339真 345真 |

### 3.8 lib/risk.js

| ID | 条件・操作 | 期待結果 | 対象分岐 |
| --- | --- | --- | --- |
| RSK-01 | `main` も `master` もないリポジトリで `diffSinceMain`・`assess` | null。高リスク（分からないときは高） | 36真 |
| RSK-02 | `main` と共通の祖先がないブランチ（`git checkout --orphan`） | null。高リスク | 39真 |
| RSK-03 | plan の工程で plan.md・spec.md がない | 高リスク | 50偽 |
| RSK-04 | plan.md のファイルの表に、1 列目が空の行 | その行を数えない | 53項 |
| RSK-05 | config.json がない／`risk` がない／`high_paths` がない | 3 つとも例外にならず、決まったルールだけで判定 | 64項 |
| RSK-06 | `high_paths: ["src/core/"]` で、`src/core/a.js` を変える／`src/b.js` を変える | 前者は高（「このアプリで高リスクと決めた場所」）。後者は低 | 71真 71偽 |
| RSK-07 | パスはふつうで、足した行に `DROP TABLE` | 高（「内容に「DROP TABLE」」） | 75真 |
| RSK-08 | ふつうのファイルを 10 件／11 件変える | 10 件は低、11 件は高 | 77真 |

### 3.9 lib/tdd.js

| ID | 条件・操作 | 期待結果 | 対象分岐 |
| --- | --- | --- | --- |
| TDL-01 | tasks.md がない機能で `parseTasks` | 空の配列 | 54真 |
| TDL-02 | タスクの表に、ID が空の行・形の違う行・「やること」が空の行 | 前の 2 つは除く。最後の `title` は空 | 61真 61項 64項 |
| TDL-03 | 「やること」「テストのファイル」の列がない表 | 例外にならず、`title` は空、`testFiles` は空の配列 | 64偽 68偽 |
| TDL-04 | tasks.md から消えたタスクと、修正タスク（F-01）がある状態で `syncState` | 消えたタスクの記録は消え、F-01 は残る | 83真 |
| TDL-05 | `allTasks(root, id, {})`／`testFiles` のない修正タスク | 例外にならない。`testFiles` は空の配列 | 89項 91項 |
| TDL-06 | `activeTask({})`・`remaining({})`・`exceptions({})` | null・空の配列・空の配列 | 96項 100項 161項 |
| TDL-07 | ない場所で `snapshot`（git を起動できない） | `{src:{}, tests:{}}` | 106項 |
| TDL-08 | 中に別の git リポジトリのフォルダがある／追跡済みのファイルを消した状態で `snapshot` | どちらも飛ばし、ほかのファイルは記録する | 114真 117例外 |
| TDL-09 | `changed(undefined, {a:1})`・`changed({a:1}, undefined)`・`changed(undefined, undefined)` | `["a"]`・`["a"]`・`[]` | 128項 |
| TDL-10 | 4 MB より長い出力のコマンドを `runCommand` | `out` は最後の 4 MB、`tail` は最後の 30 行 | 145真 |
| TDL-11 | ない場所で `runCommand` | `broken` が true。`error` に理由 | 148真 |
| TDL-12 | `history` のないタスクで `exceptions` | 例外にならず、空の配列 | 162項 |

### 3.10 lib/trace.js

| ID | 条件・操作 | 期待結果 | 対象分岐 |
| --- | --- | --- | --- |
| TRC-01 | 1 列目が空の行がある表を `analyze` | その行を数えない。エラーにしない | 81真 |
| TRC-02 | 優先度が空の REQ を `analyze`・`renderTraceMd` | Must と同じく漏れを確かめる。表には「—」 | 97項 234項 |
| TRC-03 | plan.md のファイルの表に、ID のない行 | リンク切れにしない | 103項 |
| TRC-04 | requirements.md がないまま `analyze`（時点は requirements） | 例外にならず、AC の漏れを出さない | 129偽 |
| TRC-05 | REQ を参照しない AC | 警告「孤立」。エラーにはしない | 131真 |
| TRC-06 | タスクが、ない `001-T-99` を「先に終わらせるタスク」にしている | リンク切れのエラー。循環とはみなさず、止まらずに終わる | 185偽 |

### 3.11 state.js

| ID | 条件・操作 | 期待結果 | 対象分岐 |
| --- | --- | --- | --- |
| STA-01 | 準備していないプロジェクトで `show` | 終了コード 1。「まだ準備していません」 | 39真 |
| STA-02 | 機能がない状態で `start` | 終了コード 1。「作業中の機能がありません」 | 45真 |
| STA-03 | `.ai-dev/templates/requirements.md` を消して `start` | 終了コード 1。工程の状態は変わらない | 55真 |
| STA-04 | `new`（引数なし）・`new Login`・`new -a` | 終了コード 1。機能は作られない | 81真 |
| STA-05 | `specs/` を消して `new login` | 001-login ができる | 86偽 |
| STA-06 | config.json の `branch_rules` を消して `new login` | ブランチ `feature/001-login` ができる | 100項 |
| STA-07 | 作るブランチと同じ名前がもうある状態で `new login` | 機能はでき、「作れませんでした」と git の理由が出る | 103偽 103項 |
| STA-08 | `PATH` から git を外して `new login` | 例外にならず、機能はでき、「作れませんでした」 | 103偽 103項 |
| STA-09 | 状態を直接作る: 知らない工程名で `start` | 終了コード 1。「まだ作られていません」 | 110真 |
| STA-10 | tasks.md の表が空のまま、実装の工程を `start` | 終了コード 1。「タスクがありません」 | 118真 |
| STA-11 | レビューの承認のあとに src を変えてコミットし、受け入れを `start` | 終了コード 1。「受け入れを始められません」 | 125真 |
| STA-12 | `ui`・`ui stop` | 終了コード 1。使い方を出す | 136真 |
| STA-13 | `note --done`（値なし）／`note --foo x` | 前者は空で記録。後者は終了コード 1 で、メモは変わらない | 167項 170偽 |
| STA-14 | 機能が 2 つあるときに `switch 001-login`／ない ID に `switch` | 前者は切り替わり、PATH.md の ▶ も動く。後者は終了コード 1 | 180真 180偽 437真 |
| STA-15 | request の工程で `trace` | 「確かめるものはまだありません」。終了コード 0 | 190真 |
| STA-16 | 差し戻しの直後に `rewind design --reason X`（UI設計あり） | UI設計を作業中に戻す | 202真 |
| STA-17 | `rewind tasks`／`rewind tasks --reason`（値なし）／`rewind foo --reason X` | すべて終了コード 1。状態は変わらない | 204偽 204項 205真 206真 |
| STA-18 | 差し戻しの直後に、UI設計のない機能で `rewind ui --reason X` | 終了コード 1。「戻り先にできません」 | 211真 |
| STA-19 | plan に差し戻した直後に `rewind implement --reason X` | 終了コード 1。「今の工程より先です」 | 222真 |
| STA-20 | レビューから差し戻した直後に `rewind implement --reason X` | implement のまま。`tdd` の記録が残り、`rewind_pending` が消える | 224偽 |
| STA-21 | `amend`（引数なし）／`amend 001-AC-01-01 --note`／`… --note x --reason`／`… --foo x` | すべて終了コード 1。amendments.md は作られない | 241項 242偽 242項 245真 |
| STA-22 | 受け入れ以外の工程で `verify 001-AC-01-01 pass` | 終了コード 1。今の工程を出す | 254真 |
| STA-23 | 受け入れで `verify`／`verify <ID>`／`verify <ID> fail --foo x`／`verify <ID> fail --reason`／`verify <ID> fail --note 違う` | 前の 4 つは終了コード 1。最後（改名前の名前）は不合格として記録 | 257真 261真 261項 262項 |
| STA-24 | 人が確かめる項目が 2 件あり、1 件だけ `verify … pass` | 「結果がまだの項目: 1件」と残りの ID | 268真 |
| STA-25（済） | 状態を直接作る: tasks・作業中で、UI設計が作業中。`advance` | 終了コード 1。「UI設計が未承認です」 | 284真 |
| STA-26（済） | requirements.md を消して `advance` | 終了コード 1。「成果物 … がありません」 | 289真 |
| STA-27（済） | `.ai-dev/templates/requirements.md` を消して `advance` | LOCK の確認を飛ばして進む | 290偽 |
| STA-28（済） | requirements.md の見出しを壊して `advance` | 終了コード 1。LOCK の理由 | 292真 |
| STA-29（済） | AC のない REQ がある requirements.md で `advance` | 終了コード 1。「漏れ」を出し、工程は変わらない | 296真 |
| STA-30（済） | 実装の `advance`: (a) すべて完了 (b) 状態を直接作り、`tdd` がない | (a) review へ進む (b) 終了コード 1。「記録なし」 | 299偽 299項 |
| STA-31（済） | レビューの `advance`: 別の AI の判定がない | 終了コード 1。判定がない理由 | 305真 307真 |
| STA-32（済） | レビューの `advance`: 判定は合格で、`main` からの差分は src/a.js だけ（低リスク）。準備のファイルは先に `main` に入れておく | 承認なしで acceptance へ進む。`approved` に review が入る | 307偽 |
| STA-33（済） | STA-32 で差分に `src/auth.js` もある | 終了コード 1。「高リスクなので、人の承認が必要です」。工程は変わらない | 307偽 |
| STA-34（済） | `risk high --reason 影響が大きい` → 引数なしの `risk` | 1 回目も 2 回目も「高」と、その理由が出る | 326真 326偽 328偽 331偽 333真 445真 |
| STA-35（済） | `risk high`／`risk high --reason`（値なし）／`risk low` | すべて終了コード 1。`risk_forced` は変わらない | 328真 328項 331真 |
| STA-36（済） | `risk`: plan の工程／低リスクの差分だけのレビューの工程 | 前者は plan.md から、後者は差分から判定。低のときは理由の行がない | 332真 332偽 333偽 |
| STA-37（済） | レビュー以外の工程、または中断中に `fix` | 終了コード 1。「レビューの工程でだけ使えます」 | 340真 340項 |
| STA-38（済） | レビューで問題がない（blocker なし・判定は合格・機械チェックも合格）ときに `fix` | 終了コード 1。「直す問題がありません」 | 340偽 344真 344項 |
| STA-39（済） | `fix`: (a) 未解決の blocker だけ (b) 判定が不合格だけ (c) 機械チェックが不合格だけ | 3 つとも implement に戻り「1/3回目」。`review_check` が消え、`approved` から implement が外れる | 341項 343項 344偽 344項 345偽 345項 346項 446真 |
| STA-40（済） | `fix_rounds` が 3 のときに `fix` | 終了コード 1。「3回直しても合格しません」。工程は変わらない | 345真 |
| STA-41 | 受け入れの前に `pr` | 終了コード 1。pr.md は作られない | 359真 |
| STA-42 | 完了した機能で `pr`: UI設計あり・低リスクの差分 | 画面の部品の ID、変えたファイル、「リスク: 低」が入る。「見てほしいところ」は進行役が書く欄になる | 368偽 373真 375真 377偽 379偽 |
| STA-43 | 機能がない状態で `show` | 「まだ機能はありません」 | 392真 |
| STA-44 | 機能が 2 つあり、1 つは UI設計が作業中。状態を直接作り、もう 1 つは `ui.status` が知らない値。`show` | 今の機能だけに ▶。`ui:` の行に状態（知らない値はそのまま） | 395偽 397真 397項 404真 |
| STA-45 | 状態を直接作る: `current` が null で機能がある。`show` | 一覧だけを出し、終了コード 0 | 400真 |
| STA-46 | 今の機能の成果物を消して `show` | 「… がありません」 | 409真 |
| STA-47 | テンプレートの原本を消して `show` | LOCK の確認を飛ばし、例外にならない | 413真 |
| STA-48 | 成果物の見出しを壊して `show` | 「確認が必要なこと」に LOCK の理由 | 415真 |
| STA-49 | 成果物がそろい、すべてコミット済みで `show` | 「ファイルの状態: 問題なし」 | 418偽 425偽 |
| STA-50 | `note`（引数なし）のあとに `show` | 「やったこと=- / 次=-」。「未解決」は出ない | 424項 424偽 |
| STA-51 | 知らない命令 `foo` | 終了コード 1。使い方を出す | 447偽 |

### 3.12 tdd.js

| ID | 条件・操作 | 期待結果 | 対象分岐 |
| --- | --- | --- | --- |
| TDD-01 | 準備していないプロジェクトで `status` | 終了コード 1。「まだ準備していません」 | 31真 |
| TDD-02 | 機能がない状態で `status` | 終了コード 1。「作業中の機能がありません」 | 34真 |
| TDD-03 | 実装以外の工程、または中断中に `status` | 終了コード 1。今の工程を出す | 35真 |
| TDD-04 | config.json の中身が `null` のときに `start 001-T-01` | 例外にならず、「test_command が空です」 | 39項 |
| TDD-05 | タスクを始めずに `red`・`green`・`refactor` | 終了コード 1。「着手中のタスクがありません」 | 44真 |
| TDD-06 | `test_command` がないコマンド／127 で終わるコマンドで `red` | 終了コード 1。「コマンドが見つかりません」。red として記録せず、失敗の回数も増えない | 98真 98項 |
| TDD-07 | Windows で `ComSpec` をない場所にして `red` | 終了コード 1。起動のエラーの文を出し、red として記録しない | 98真 98項 |
| TDD-08（済） | pre-commit フックが (a) 理由を出して (b) 何も出さずに失敗。`red` | 終了コード 1。「コミットできませんでした」（(a) は理由つき）と出て、段階も失敗の回数も変わらない | 105真 106項 107偽 |
| TDD-09 | `status`: どのタスクも始めていない（T-02 は T-01 待ち） | T-02 に「T-01 の完了待ち」。着手できるのは T-01 だけ | 120真 120項 121真 121偽 124偽 125項 126真 333真 |
| TDD-10 | `status`: T-01 が red | 「着手中: 001-T-01」 | 120偽 124真 |
| TDD-11 | `status`: T-01 だけ完了 | 待ちの表示が消え、T-02 に着手できる | 125項 126真 |
| TDD-12 | `status`: すべて完了 | 「すべてのタスクが完了しました」 | 126偽 127真 |
| TDD-13 | `status`: 2 つのタスクが互いを待っている | 「着手できるタスクがありません」 | 127偽 |
| TDD-14（済） | T-03 が、ない T-99 を待っている。`status` と `start 001-T-03` | どちらも着手できないと答え、T-99 が tasks.md にないことを理由に出す | 125項 |
| TDD-15 | `start`（引数なし） | 終了コード 1。「(指定なし)」 | 134項 |
| TDD-16 | 完了したタスクを `start` | 終了コード 1。「もう完了しています」 | 138真 |
| TDD-17 | green で製品コードを書いてから `back`。テストを直し、通るまま `red` | `red-after-back` として記録し、green へ進む | 187真 |
| TDD-18 | `green` で lint が 0／1／127 で終わる | 0 は refactor へ進む。1 と 127 は終了コード 1 で green のまま、失敗の回数が 1 増える | 230真 233真 233偽 233項 |
| TDD-19 | `refactor` でテストが失敗 | 終了コード 1。refactor のまま、失敗の回数が 1 増える | 251真 |
| TDD-20 | `refactor` で lint が 0／1／127 で終わる | 0 は完了。1 と 127 は終了コード 1 で refactor のまま | 257真 260真 260偽 260項 |
| TDD-21 | `back --reason`・`reset-base --reason`（どちらも値なし） | 終了コード 1。「理由が必要です」 | 276項 291項 |
| TDD-22 | `back` の直後、製品コードを変えずに `reset-base --reason X` | 「変わったファイル: なし」 | 301項 |
| TDD-23 | `add-fix ""`／`add-fix --title`（値なし）／`add-fix --foo x` | すべて終了コード 1。修正タスクは増えない | 308項 309項 311偽 |
| TDD-24 | `--fix-of` で作った機能で、元の機能にもない AC を `add-fix --ac` に指定 | 終了コード 1。両方の requirements.md を見たことが出る | 322真 |
| TDD-25 | 知らない命令 `foo` | 終了コード 1。使い方を出す | 341偽 |

### 3.13 setup.js

`gh` の有無で結果が変わらないように、SET-01・02 は `child_process.spawnSync` を置きかえてから `require` する。

| ID | 条件・操作 | 期待結果 | 対象分岐 |
| --- | --- | --- | --- |
| SET-01 | `gh` が起動できない（`error` あり、出力は null） | 「gh がインストールされていません」 | 32項 41真 |
| SET-02 | `gh auth status` が終了コード 1 | 「未ログイン（…）」 | 41偽 |
| SET-03（済） | `detect`（CLI）を空のプロジェクトで動かす | JSON を出し、ファイルは作らない。コマンドは空で、理由は「見つからなかった」 | 215真 |
| SET-04（済） | pyproject.toml に `pytest`・`pytest-cov`・`ruff` | 3 つのコマンドが Python のものになる | 63真 65真 69真 73真 97偽 98偽 102偽 |
| SET-05（済） | pyproject.toml にどれもない | 3 つとも空 | 65偽 69偽 73偽 |
| SET-06（済） | package.json の scripts に `test`・`coverage`・`lint` | `npm test`・`npm run coverage`・`npm run lint` | 78真 79項 80真 80項 85真 85項 92真 92項 |
| SET-07（済） | package.json に `test` と devDependencies の `c8` | `coverage_command` は `npx c8 npm test` | 84項 85偽 88真 88項 |
| SET-08（済） | package.json が `{}` | 例外にならず、3 つとも空 | 79項 80偽 84項 85偽 88偽 92偽 |
| SET-09（済） | SET-04 の pyproject.toml と SET-06 の package.json の両方 | Python のほうを優先する | 80偽 80項 85偽 85項 88偽 88項 92偽 92項 |
| SET-10（済） | package.json が壊れている状態で `apply` | 終了コード 1。`.ai-dev/` は作られない | － |
| SET-11（済） | `apply foo --set test_command="npm test" --set coverage_min=90` | `foo` は無視。前者は文字列、後者は数値で入る | 109真 |
| SET-12（済） | `apply --set`／`apply --set abc` | 終了コード 1。「key=value の形」。`.ai-dev/` は作られない | 110項 112真 |
| SET-13 | 最後に改行のない `.gitignore` があるプロジェクトで `apply` | 元の行を残し、つながらずに 4 行を足す | 127真 131真 131項 132真 |
| SET-14 | 準備したあとに config.json だけを消して `apply` | 今あるテンプレート・`.gitignore`・`.gitattributes`・deny・文書を変えず、作ったという報告にも出さない | 130真 148真 168偽 171偽 172偽 174偽 175偽 177偽 178偽 |
| SET-15 | `CLAUDE_PROJECT_DIR` なしで `detect` | 今のフォルダを見る | 213項 |
| SET-16 | 準備の直後に `sync-templates` | 「テンプレートはすべて最新です」 | 222真 222項 |
| SET-17 | 引数なし・知らない命令 | 終了コード 1。使い方を出す | 225偽 |
| SET-18 | `require("scripts/setup.js")` | `main` は動かず、関数だけを使える | 233偽 |

### 3.14 profile.js・review.js（CLI）

| ID | 対象 | 条件・操作 | 期待結果 | 対象分岐 |
| --- | --- | --- | --- | --- |
| PRC-01 | profile.js | `CLAUDE_PROJECT_DIR` なし、準備していない場所で `show spec` | 既定値の JSON を出す | 13項 14偽 |
| PRC-02 | profile.js | `list` | 7 つの工程の型とモデルを出す | 15偽 16真 |
| PRC-03 | profile.js | 知らない命令／`show なし` | 終了コード 1。理由を出す | 16偽 22例外 |
| PRC-04 | profile.js | `require("scripts/profile.js")` | `main` は動かない | 28偽 |
| RVC-01 | review.js | 準備していないプロジェクトで `check` | 終了コード 1。「まだ準備していません」 | 20真 |
| RVC-02 | review.js | 引数なし・知らない命令 | 終了コード 1。使い方を出す | 22真 |
| RVC-03 | review.js | 機能がない状態で `check` | 終了コード 1。「作業中の機能がありません」 | 26真 |
| RVC-04 | review.js | 実装の工程で `check` | 終了コード 1。今の工程を出し、review-checks.md は作らない | 27真 |
| RVC-05 | review.js | config.json の中身が `null` のときに `check` | 例外にならず、「test_command が空」で終了コード 1。「通る」の行は出ない | 29項 33偽 |
| RVC-06 | review.js | テスト・lint・カバレッジがすべて通り、指摘も例外もない | 問題 0 件・警告 0 件。「警告」の見出しは出ない。終了コード 0 | 35偽 |

## 4. C1 の対象から外す分岐

どんな入力でも通らないもの。**14 分岐（0.6%）**。残りをすべて通すと C1 は 99.4% になる。

| 場所 | 分岐 | 理由 |
| --- | --- | --- |
| hooks/pre-tool.js | 60偽 | `Error` 以外や、文のないエラーを投げる場所がない |
| hooks/pre-tool.js | 176真 178真 | 先に `fences.js` の柵が同じ場所を止める（二重の守り） |
| lib/fences.js | 307偽 307項 | その前の `if` と同じ形を調べているので、必ず一致する |
| lib/fences.js | 489項 502項 503項（`{}` だけ） | 呼び出し側の `check()` が、必ずオブジェクトを渡す |
| lib/tdd.js | 134項 | どのタスクにも `testFiles` が必ず入る |
| lib/trace.js | 58偽 184項 | 形を確かめた ID・登録済みの ID しか渡らない |
| state.js | 267項 | 直前の `recordVerify` が必ず値を入れる |
| state.js | 318偽 | `advance` できる工程では、トレースの結果が必ずある |
| tdd.js | 107真 | `git commit --allow-empty` なので「変更がない」失敗が起きない |

PRE-19 を直したあとも、pre-tool.js の `161真` は表に足さない。`touch .ai-dev/templates/a.md` は `fences.js` では止まらず、ここで止めるため（PRE-19 と同じときに足した。それまでは止まっていなかった）。

## 5. ケースを作るときに見つけたこと

一時プロジェクトで動かして確かめた。「直した」と書いたもの以外は、まだ直していない。

| 重さ | 内容 | ケース |
| --- | --- | --- |
| 高（直した） | worktree で動く AI は、本体の `.ai-dev/config.json`・テンプレート・`specs/` の成果物と trace.md を `Write` で書きかえられる。シェルでも `specs/` に書けた。凍結・LOCK・`test_command` の守りをすり抜ける。`state.json` と PATH.md は止まる | PRE-21 FEN-25 |
| 中（直した） | 読むだけのコマンドでも、`2>/dev/null` を付けるとテンプレートと判定ファイルの柵に止められる。直すときに、`touch` でテンプレートの場所にファイルを作れることも見つけ、止めるようにした | PRE-17 PRE-19 |
| 低（直した） | ないタスクを待つタスクについて、`tdd.js status` は着手できると出し、`start` は断る（ふつうは、先にトレースのリンク切れで止まる） | TDD-14 |

**決まったこと**

- **Q1（TDD-08）**: コミットに失敗したら、TDD の段階を進めずに止める（2026-12-15）。
