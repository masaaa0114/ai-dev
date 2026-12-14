# ai-dev プラグイン仕様まとめ（v0.1.0）

作成日: 2026-11-12 ／ 根拠: `C:\dev\ai-dev` のコード（スキル・エージェント・フック・scripts・テンプレート）
図の見た目版は `docs/flow.html`（4つの図）。

## 1. 概要
要望書から受け入れまでの工程を、人の承認を挟みながら案内する Claude Code プラグイン。

- 進行役（スキル）とサブエージェントを分ける。進行役は人との質問・承認の中継だけを行い、成果物はサブエージェントが作る。
- 承認の記録・成果物の凍結・push 禁止・TDD の段階強制は、フックとスクリプトが担う。
- テストの失敗・成功はスクリプトが実際に動かして判定する（AI の自己申告は信用しない）。

## 2. 構成要素

| 区分 | 場所 | 役割 |
| --- | --- | --- |
| スキル | `/ai-dev:dev` | 入口。準備・工程の進行・承認の中継・再開 |
| スキル | `/ai-dev:ui` | UI のある機能の UI設計（案出し→直すの往復） |
| サブエージェント | `requirements` / `spec` / `plan` / `tasks` | 各成果物の md を書く |
| サブエージェント | `implement` | 1タスクを TDD で実装 |
| サブエージェント | `review` | 実装を書いていない別の目で指摘を書く（コードは直せない） |
| サブエージェント | `ui-designer` | モック作成（brief / explore / refine / finalize） |
| サブエージェント | `plan-check` | 実装計画（plan.md）を書いていない別の目で確かめ、判定を書く |
| フック | PreToolUse | 承認質問の検証、編集・コマンドの拒否 |
| フック | PostToolUse（AskUserQuestion） | 人の答えを state.json に記録。承認を書ける唯一の場所 |
| フック | SessionStart | scripts の場所と作業中の機能を通知 |
| スクリプト | `state.js` | new [--fix-of 機能ID] / start / show / trace / note / switch / rewind / amend / ui start / verify <ID> pass\|fail [--reason]（受け入れで人が確かめた項目の結果を記録） |
| スクリプト | `tdd.js` | status / start / red [--waive]（lint も確かめる）/ green / refactor / back（green・refactor から）/ reset-base（back の直後だけ）/ add-fix |
| スクリプト | `review.js` | `check`：機械チェック（テスト・lint・カバレッジ・ACとテストの対応・TDD記録・指摘） |
| スクリプト | `setup.js` | detect / apply / sync-templates |
| スクリプト | `profile.js` | 工程ごとの型（モデル・方針）を返す |
| テンプレート | `templates/*.md` | 成果物の雛形。`EDIT` ブロックの外は LOCK（変更不可） |

## 3. 工程と成果物

| # | 工程 | 成果物 | 担当 | 型（既定モデル） |
| --- | --- | --- | --- | --- |
| 1 | request | request.md | 人（AI は写すだけ） | － |
| 2 | requirements | requirements.md（REQ・AC） | requirements | 安定型（sonnet） |
| ★ | ui（任意・画面あり） | ui.md + ui/mock.html | ui-designer | 探索型（opus） |
| 3 | spec | spec.md（SPEC） | spec | 安定型 |
| 4 | plan | plan.md・plan-verdict.md | plan・plan-check | 探索型 |
| 5 | tasks | tasks.md（T） | tasks | 安定型 |
| 6 | implement | テストとコード | implement | 安定型 |
| 7 | review | review.md・review-checks.md・review-verdict.md | review | 安定型 |
| 8 | acceptance | acceptance.md（人が確認） | 人 | － |

### 工程名と開発の段階（`dev-process.md`）の対応

| 工程ラベル（`PHASE_LABELS`） | `dev-process.md` の段階 |
| --- | --- |
| 要望書（request） | 1 要望 |
| 要件定義（requirements）・仕様（spec） | 2 仕様 |
| UI設計（ui） | 2 仕様（画面がある機能だけ） |
| 実装計画（plan）・タスク分け（tasks） | 3 設計 |
| 実装（implement） | 4 テスト（実装を含む） |
| レビュー（review） | 5 レビュー |
| 受け入れ（acceptance） | 6 受け入れ |

### 名前の決まり
- AI の確認役が書く合否の判定は `<工程>-verdict.md`。機械が作るのは `*-checks.md`・`trace.md`・`acceptance.md`。人が読む指摘は `review.md`。
- 理由を渡すオプションは `--reason`。
- 表でほかの ID を参照する列は `対象<種別>`（対象US・対象REQ・対象AC・対象SPEC・対象DSG）。
- 改名前の名前（`design.md`・`design/`・`design-check.md`・`ai-review.md`・列 `対応FR`／`関係AC/SPEC`・`state.json` の `design`・`phase_profiles.design`）は、読むだけは続ける。ファイルは改名しない。

- 型は `.ai-dev/config.json` の `profiles` / `phase_profiles` で変更できる。
- ID: `NNN-REQ-n`、`NNN-AC-n-m`、`NNN-SPEC-n`、`NNN-T-n`、`NNN-DSG/UX/VC-n`。
- トレース（REQ → AC・SPEC → T）: 漏れ・リンク切れ・ID の重複・タスクの循環は**エラー**（承認の質問が止まる）。孤立とタグ（確定/推定/要確認）の引き継ぎは**警告**。

## 4. 全体フロー

```mermaid
flowchart TD
    S0([/ai-dev:dev]) --> CFG{".ai-dev/config.json がある?"}
    CFG -- いいえ --> SET["setup.js detect → 案を人に提示 → apply → コミット"]
    SET --> NEW
    CFG -- はい --> SHOW["state.js show（中断中なら 続きから/最初から）"]
    SHOW --> NEW["state.js new slug: 機能ID採番・feature ブランチ作成"]
    NEW --> REQ["request: 人が要望書を書く"] --> A1{{承認}}
    A1 --> RQ["requirements (sonnet/安定型)"] --> A2{{承認}}
    A2 --> UI{"画面あり & UI設計を使う?"}
    UI -- はい --> DES["UI設計の流れ（4.3）"] --> SP
    UI -- いいえ --> SP["spec"]
    SP --> A3{{承認}} --> PL["plan (opus/探索型)"] --> A4{{承認}}
    A4 --> TK["tasks"] --> A5{{承認}}
    A5 --> IM["implement: タスクごとに TDD（4.2）"]
    IM --> A6{{"承認（全タスク done のときだけ記録）"}}
    A6 --> RV["review: 別エージェント・コード編集禁止・review.js check"]
    RV --> A7{{"承認（質問は出せる。blocker 未解決・機械チェックに問題があれば「承認」は記録されない）"}}
    A7 --> AC["acceptance: 人が実際に触って確認し、state.js verify で項目ごとに記録"] --> A8{{"承認（未確認・不合格の項目があれば「承認」は記録されない）"}}
    A8 --> DONE([完了: マージと push は人])
    RV -. 差し戻し .-> RW
    AC -. 差し戻し .-> RW{"戻り先を人が選ぶ: implement / tasks / spec / requirements / ui"}
    RW -- implement --> FIX["tdd.js add-fix で修正タスク追加 → TDD で直す"] --> IM
    RW -- tasks/spec/requirements --> BACK["その工程以降の承認を取り消し、凍結を解いてやり直し"]
    RW -- ui --> DRE["UI設計だけ再オープン（他の承認は取り消さない）"] --> DES
```

### 4.1 承認ゲート（各「承認」の中身）

```mermaid
sequenceDiagram
    participant D as 進行役(/dev)
    participant H1 as PreToolUse フック
    participant U as 人
    participant H2 as PostToolUse フック
    participant ST as state.json
    D->>D: state.js trace
    D->>H1: AskUserQuestion "[approve:001:spec] …"（answers なし）
    H1->>H1: answers 事前記入・サブエージェントからは拒否。工程/状態・LOCK・トレース・UI設計の未承認を検証
    H1->>U: 質問を表示
    U->>H2: 承認 / 修正 / 差し戻し / 一時中断
    H2->>ST: 承認=approved に追加・次工程・凍結・trace.md 更新
    H2->>ST: 差し戻し=1つ前へ・以降の承認を取消
    H2->>ST: 一時中断=status paused
    H2-->>D: [ai-dev] 結果を通知
    D->>D: 承認ならコミット approve(NNN): 工程
```

### 4.2 implement の TDD ループ（タスクごと）

```mermaid
flowchart LR
    ST["tdd.js status: 依存が終わったタスク"] --> S["tdd.js start T"]
    S --> R["red: テストだけ編集可"]
    R --> RV{"tdd.js red: テストが失敗した?"}
    RV -- いいえ --> R
    RV -- "はい / --waive 理由" --> G["green: 製品コードだけ編集可"]
    G --> GV{"tdd.js green: 通った? テスト未変更?"}
    GV -- いいえ --> G
    GV -. テストが悪い .-> BK["tdd.js back --reason"] --> R
    GV -- はい --> RF["refactor: テスト編集不可"]
    RF --> RFV{"tdd.js refactor: テストと lint が通る?"}
    RFV -- いいえ --> RF
    RFV -- はい --> DN["タスク完了（各段階をコミット）"] --> ST
```

### 4.3 UI設計の流れ（往復型）

```mermaid
flowchart TD
    DS["state.js ui start（requirements 承認後・spec の前だけ）"] --> B["brief: 目的・端末・好みを質問（最大3回）"]
    B --> E["explore: 2〜3案のモック A/B/C"]
    E --> SEE["人がモックを見る（Chrome 連携 or ブラウザ）"]
    SEE --> PICK{"これでよい?"}
    PICK -- 直す --> RF["refine（最大5往復）"] --> SEE
    PICK -- はい --> FN["finalize: mock.html と ui.md §3〜7"]
    FN --> AP{{"UI設計の承認"}}
    AP -- 差し戻し --> E
    AP -- 一時中断 --> PZ["決定ログにメモ → ui start で再開"]
    AP -- 承認 --> FZ["凍結。承認されるまで spec 以降の承認は止まる"]
```

## 5. ガードレール（フック・スクリプトが強制）

| 対象 | ルール |
| --- | --- |
| 承認 | 記録できるのは PostToolUse フックだけ。answers の事前記入・サブエージェントからの質問は拒否 |
| 承認の前提 | 工程・状態の一致、LOCK 範囲、トレースのエラーなし。review は新鮮な機械チェック通過・blocker 解決済み |
| 凍結 | 承認済みの成果物は編集不可。直すには人の「差し戻し」が必要 |
| LOCK | `EDIT` ブロック外（見出し・章立て・説明）は変更不可。Edit/Write の変更後内容を事前に検証 |
| 自動生成物 | trace.md / acceptance.md / review-checks.md / amendments.md / PATH.md は手編集不可 |
| 状態 | state.json の直接編集・Bash での操作は拒否。state.js の変更系命令は進行役のみ |
| TDD | タスク未開始はコード不可。red はテストのみ、green・refactor は製品コードのみ |
| review / acceptance | コードとテストは編集不可 |
| テンプレート原本 | `.ai-dev/templates` は変更不可 |
| push | AI の `git push` は禁止（`git -C x push` なども検出）。setup.js が deny ルールも設定 |
| UI設計ゲート | UI設計が未承認の間は spec の承認質問と `state.js start` が止まる |

## 6. 承認の4つの答え

| 選択 | 動き |
| --- | --- |
| 承認 | 次工程へ。成果物を凍結し trace.md を更新。`approve(NNN): 工程` でコミット |
| 修正 | 状態は変えず、何を直すか聞いてから再度承認を求める |
| 差し戻し | 1つ前の工程へ戻り、以降の承認を取り消す。review・acceptance からは戻り先を追加で質問 |
| 一時中断 | status=paused。`state.js note` で中断メモ（done/next/open）を残す |

人の判断は成果物の決定ログ（`EDIT:decision-log`）に「日付・決定・理由と没案・決定者」で記録する。機能をまたぐ決定は `docs/decisions.md`。

## 7. review・acceptance
- 機械チェック（`review.js check`）: テスト・lint・カバレッジ（既定 `coverage_min=80`）・ACとテストの対応・TDD記録・未解決指摘 → `review-checks.md`。
- 指摘の重大度: blocker / major / minor。原因: コード / タスク / 仕様 / 要件 / UI（AI の推奨。戻り先は人が決める）。
- acceptance: 自動テストで確認した AC の表と、人が触って確認する AC・画面確認項目（VC）を `acceptance.md` に出し、人が1つずつ確認する。

## 8. 補助機能
- `amend`: 承認済みの上流（ACなど）への後からの差分を、成果物を書き換えず `amendments.md` に記録。review と acceptance が読む。
- `red --waive`: 新しい振る舞いがなく最初から通るタスクだけ、理由付きで red を免除。
- `add-fix`: レビュー指摘ごとに修正タスク `NNN-F-xx` を追加。
- `sync-templates`: プラグインの新しいテンプレートを準備済みプロジェクトに配る。

## 9. config.json の主な設定
`test_command` / `lint_command` / `coverage_command` / `coverage_min`（80）/ `branch_rules`（`feature/{NNN}-{slug}`、`task/{NNN}-T-{xx}`）/ `profiles` / `phase_profiles`。`setup.js detect` が package.json や pyproject.toml から案を自動検出する。

## 10. プロジェクト側に生成されるファイル
```
.ai-dev/{config.json, state.json, templates/}   state.json は gitignore
specs/constitution.md
specs/<NNN-slug>/{request, requirements, spec, plan, tasks, review}.md
specs/<NNN-slug>/{ui.md, ui/mock*.html}          画面ありのとき
specs/<NNN-slug>/{trace, review-checks, acceptance, amendments}.md   自動生成
PATH.md   state.json から自動生成
```

## 11. docs/flow.html の更新内容（2026-11-12）
- 図1: 任意の design ノードを追加。受け入れ・レビューからの差し戻しは「まず実装へ→戻り先を人が選ぶ」に修正し、戻り先に design を追加。
- 図4（新規）: design の流れ。
- 図3: 説明文に `add-fix`（修正タスク）を追記。
- ガードの表: 承認の質問の前提、レビュー・受け入れの承認条件、design のゲート、自動生成物の5行を追加。
- 図2・図3 本体はコードと一致していたため変更なし。

## 追記（2026-11-22：003-asset-list・004 の運用で見つかった改善の反映）

- トレース：他の機能の ID（`NNN-` が違うもの）はリンク切れにならない。修正の機能が元の機能の AC・DSG を参照できる。
- `tdd.js red`：lint も確かめる。「人が確認」の AC は、テストに ID がなくてもよい。`back` は green・refactor から使え、`back` の直後の red は、テストが最初から通っても受け付ける（red は最初の回で確認済みのため）。
- 承認の質問：レビュー・受け入れは、問題があっても質問は出せる（「差し戻し」を選べるように）。「承認」だけは、機械チェックの問題・未解決の blocker・未確認や不合格の項目があるあいだ、`post-tool.js` が記録しない（`lib/review.js` の `approvalBlocker`）。
- 答えの分類：「差戻」「差戻し」「差し戻す」「中断」などの表記ゆれも受け付ける。
- 受け入れの結果記録：`state.js verify <ID> pass|fail [--reason]`。`acceptance.md` に ✓／✗ が反映され、すべて合格になるまで「承認」は記録されない。
- 受け入れ後の修正：`state.js new <slug> --fix-of <元の機能ID>`。要望書に修正元・背景・決定ログの下書きが入る。
- 画面幅ごとの確認と確認用サーバーの立て方：`docs/acceptance-browser.md`。
