# ai-dev プラグイン仕様まとめ（v0.1.0）

更新日: 2026-12-15 ／ 根拠: `C:\dev\ai-dev` のコード（スキル・エージェント・フック・scripts・テンプレート）
人向けの図解は、リポジトリ直下の `AI駆動開発プラグインの説明.html`。開発の作法と目標は `docs/dev-process.md`。

## 1. 概要
要望書から受け入れまでの工程を案内する Claude Code プラグイン。

- **人が承認するのは入口と出口だけ**：要望（request）、仕様（requirements と spec をまとめて1回）、受け入れ（acceptance）。設計（plan）とレビュー（review）は高リスクのときだけ人が承認する。ほかの工程は、機械の確認が通れば `state.js advance` で進む。
- 進行役（スキル）とサブエージェントを分ける。進行役は人との質問・承認の中継と状態の更新を行い、成果物はサブエージェントが作る。
- 承認の記録・成果物の凍結・push 禁止・TDD の段階強制は、フックとスクリプトが担う。
- テストの失敗・成功はスクリプトが実際に動かして判定する（AI の自己申告は信用しない）。
- 実装計画とレビューは、書いた AI とは別の AI（`plan-check`・`review`）が確かめ、判定ファイルを書く。判定は確認役が編集ツールで書いたものだけを信じる。

## 2. 構成要素

| 区分 | 場所 | 役割 |
| --- | --- | --- |
| スキル | `/ai-dev:dev` | 入口。準備・工程の進行（`advance` と承認の質問の使い分け）・承認の中継・再開 |
| スキル | `/ai-dev:ui` | UI のある機能の UI設計（案出し→直すの往復） |
| サブエージェント | `requirements` / `spec` / `plan` / `tasks` | 各成果物の md を書く |
| サブエージェント | `plan-check` | 実装計画（plan.md）を書いていない別の目で確かめ、`plan-verdict.md` に判定を書く |
| サブエージェント | `implement` | 1タスクを TDD で実装 |
| サブエージェント | `review` | 実装を書いていない別の目で指摘（`review.md`）と判定（`review-verdict.md`）を書く（コードは直せない） |
| サブエージェント | `ui-designer` | モック作成（brief / explore / refine / finalize） |
| フック | PreToolUse | 承認質問の検証、編集・コマンドの拒否（どのプロジェクトでも効く共通の柵は `lib/fences.js`）。柵の中のエラーは止める側に倒す |
| フック | PostToolUse（AskUserQuestion） | 人の答えを state.json に記録。承認を書ける唯一の場所 |
| フック | PostToolUse（Write・Edit、サブエージェント） | 確認役が書いた判定ファイルの中身を記録（`lib/verdict.js`） |
| フック | SessionStart | scripts の場所と作業中の機能を通知 |
| スクリプト | `state.js` | 下の表 |
| スクリプト | `tdd.js` | status / start / join・drop（並べたタスクの合流・取りやめ）/ brief（タスクの資料）/ red [--waive]（lint も確かめる）/ green / refactor / back --reason（green・refactor から）/ reset-base --reason（back の直後だけ）/ add-fix --title --ac --prevent |
| スクリプト | `review.js` | `check`：機械チェック（テスト・lint・カバレッジ・ACとテストの対応・TDD記録・指摘） |
| スクリプト | `setup.js` | detect / apply / sync-templates |
| スクリプト | `profile.js` | 工程ごとの型（モデル・方針）を返す |
| テンプレート | `templates/*.md` | 成果物の雛形。`EDIT` ブロックの外は LOCK（変更不可） |

### state.js の命令

| 命令 | 役割 |
| --- | --- |
| `show` | 状態と、成果物のチェック結果を表示 |
| `request-check` | 要望書に、空の欄（やりたいこと・背景）や、あいまいな言葉・未決の言葉が残っていないかを確かめる。残っていると要望の承認を求められない |
| `questions [request\|ui\|plan]` | 質問集（`question_context` が指すファイル）の場所と、そのうち、まだ人に聞いていない質問を表示。残っていると、要望・UI設計の承認を求められず、実装計画を先へ進められない。人がスキップすれば残りに数えない |
| `features [start]` | 機能台帳（`docs/features.md`）の問題・承認・進み具合と、次に作る機能を表示。`start` でひな形を置く |
| `new <slug> [--fix-of <機能ID>]` | 機能を作る（番号・機能ブランチ・要望書）。番号は 999 までで、その次は作らずに断る。`--fix-of` は受け入れ済みの機能の不具合を直す機能 |
| `start` | 今の工程を始める（テンプレートのコピー、TDD の記録・acceptance.md の作成） |
| `advance` | 人の承認がいらない工程（requirements・低リスクの plan・tasks・implement・低リスクの review）を、機械の確認が通れば次へ進める |
| `risk [high --reason X]` | リスク（高・低）を表示。上げることはできるが、下げられない |
| `fix` | レビューで不合格のとき、人を待たずに実装へ戻る（3回まで） |
| `pr` | 受け入れの承認のあと、PR の説明（`specs/<機能ID>/pr.md`）を作る |
| `verify <ID> pass\|fail [--reason]` | 受け入れで人が確かめた項目の結果を記録 |
| `ui start` | UI設計を始める（spec の工程のときだけ）／中断していた UI設計を再開する（どの工程でも） |
| `rewind <工程\|ui> --reason X` | 人が「差し戻し」を選んだ直後に、戻り先を指定して戻す |
| `amend <ID> --note X --reason Y` | 承認済みの上流への後からの差分を `amendments.md` に記録 |
| `note` / `switch` / `trace` | 中断メモ／作業する機能の切り替え／トレースの確認と `trace.md` の作成 |

### 機能台帳（複数の機能を作るとき。`lib/features.js`）
要望書の前に、全機能の一覧（名前・できるようになること・依存）と作る順番を `docs/features.md` に書き、人が1回承認する（`[approve:000:features]`）。そのあと、1機能ずつ工程を進める。機能が1つだけなら使わなくてよい。

- 一覧の問題（空・名前の重なり・依存が一覧にない・依存が上の行にない）があると、承認の質問も記録も止まる。
- 台帳があるとき、`new` は「承認済みで、そのあと変わっていない」「台帳にある」「依存する機能が受け入れまで終わっている」ときだけ通る。`--fix-of` の機能は確かめない。
- 承認は、一覧などの中身のハッシュと一緒に `state.json` の `feature_list` に残す。中身を変えたら承認し直す（決定ログの追記は除く）。
- ひな形の印（`EDIT:features`）がない `docs/features.md` は、台帳とみなさない。

## 3. 工程と成果物

| # | 工程 | 成果物 | 担当 | 型（既定モデル） | 次へ進む方法 |
| --- | --- | --- | --- | --- | --- |
| 1 | request | request.md | 人（AI は質問集で聞き、答えを写す） | － | 人の承認（必ず） |
| 2 | requirements | requirements.md（REQ・AC） | requirements | 安定型（sonnet） | `advance`（凍結しない。spec の承認まで直せる） |
| ★ | ui（任意・画面あり） | ui.md + ui/mock.html | ui-designer | 探索型（opus） | UI設計の承認（人） |
| 3 | spec | spec.md（SPEC） | spec | 安定型 | 人の承認（必ず。requirements もまとめて凍結） |
| 4 | plan | plan.md・plan-verdict.md | plan・plan-check | 探索型 | plan-check が合格なら `advance`。高リスクは人の承認 |
| 5 | tasks | tasks.md（T） | tasks | 安定型 | `advance` |
| 6 | implement | テストとコード | implement | 安定型 | 全タスク完了で `advance` |
| 7 | review | review.md・review-checks.md・review-verdict.md | review | 安定型 | 合格なら `advance`。高リスクは人の承認。不合格は `fix` |
| 8 | acceptance | acceptance.md（人が確認） | 人 | － | 人の承認（必ず） → `state.js pr` |

### 工程名と開発の段階（`dev-process.md`）の対応

| 工程ラベル（`PHASE_LABELS`） | `dev-process.md` の段階 | 人の承認 |
| --- | --- | --- |
| 要望書（request） | 1 要望 | 必ず |
| 要件定義（requirements）・仕様（spec） | 2 仕様 | 必ず（2つまとめて1回） |
| UI設計（ui） | 2 仕様（画面がある機能だけ） | 必ず（使うとき） |
| 実装計画（plan）・タスク分け（tasks） | 3 設計 | 高リスクの plan だけ |
| 実装（implement） | 4 テスト（実装を含む） | なし |
| レビュー（review） | 5 レビュー | 高リスクだけ |
| 受け入れ（acceptance） | 6 受け入れ | 必ず |
| －（`state.js pr`） | 7 反映 | マージのボタンは人 |

### 名前の決まり
- AI の確認役が書く合否の判定は `<工程>-verdict.md`（`plan-verdict.md`・`review-verdict.md`）。機械が作るのは `*-checks.md`・`trace.md`・`acceptance.md`。人が読む指摘は `review.md`。
- 理由を渡すオプションは `--reason`。
- 表でほかの ID を参照する列は `対象<種別>`（対象US・対象REQ・対象AC・対象SPEC・対象DSG）。
- 改名前の名前（`design.md`・`design/`・`design-check.md`・`ai-review.md`・列 `対応FR`／`関係AC/SPEC`・`state.json` の `design`・`phase_profiles.design`）は、読むだけは続ける。ファイルは改名しない。

- 型は `.ai-dev/config.json` の `profiles` / `phase_profiles` で変更できる。
- ID: `NNN-REQ-n`、`NNN-AC-n-m`、`NNN-SPEC-n`、`NNN-T-n`、`NNN-F-n`（修正タスク）、`NNN-R-n`（レビューの指摘）、`NNN-DSG/UX/VC-n`。
- トレース（REQ → AC・SPEC → T）: 漏れ・リンク切れ・ID の重複・タスクの循環は**エラー**（`advance` と承認の質問が止まる）。孤立とタグ（確定/推定/要確認）の引き継ぎは**警告**。他の機能の ID（`NNN-` が違うもの）はリンク切れにしない。

## 4. 全体フロー

```mermaid
flowchart TD
    S0([/ai-dev:dev]) --> CFG{".ai-dev/config.json がある?"}
    CFG -- いいえ --> SET["setup.js detect → 案を人に提示 → apply → コミット"]
    SET --> NEW
    CFG -- はい --> SHOW["state.js show（中断中なら 続きから/最初から）"]
    SHOW --> NEW["state.js new slug: 機能ID採番・feature ブランチ作成"]
    NEW --> REQ["request: 人が要望書を書く・事前確認"] --> A1{{"人の承認（要望）"}}
    A1 --> RQ["requirements"] --> AD1["advance（凍結しない）"]
    AD1 --> UI{"画面あり & UI設計を使う?"}
    UI -- はい --> DES["UI設計の流れ（4.3）→ UI設計の承認"] --> SP
    UI -- "いいえ（spec に『使わない』と渡す）" --> SP["spec（requirements も直せる）"]
    SP --> A2{{"人の承認（仕様 = requirements + spec）"}}
    A2 --> PL["plan"] --> PC["plan-check: plan-verdict.md"]
    PC -- 不合格 --> PL
    PC -- 合格 --> R1{"advance: リスク"}
    R1 -- 低 --> TK
    R1 -- 高 --> A3{{"人の承認（4点を見せる）"}} --> TK
    TK["tasks"] --> AD2["advance"] --> IM["implement: タスクごとに TDD（4.2）"]
    IM --> AD3["advance（全タスク done のときだけ）"]
    AD3 --> RV["review: 別エージェント・コード編集禁止・review.js check・review-verdict.md"]
    RV -- "不合格（blocker・機械チェック・判定）" --> FX["state.js fix（3回まで）"] --> FIX
    RV -- 合格 --> R2{"advance: リスク"}
    R2 -- 低 --> AC
    R2 -- 高 --> A4{{"人の承認（問題があれば「承認」は記録されない）"}} --> AC
    AC["acceptance: 人が触って確認し state.js verify で記録"] --> A5{{"人の承認（受け入れ。未確認・不合格があれば「承認」は記録されない）"}}
    A5 --> PR["state.js pr → 人が push → gh pr create"] --> DONE([マージは人])
    A4 -. 差し戻し .-> RW
    A5 -. 差し戻し .-> RW{"戻り先を人が選ぶ: implement / tasks / spec / requirements / ui（決めるまで advance・承認の質問は止まる）"}
    RW -- implement --> FIX["tdd.js add-fix --prevent で修正タスク追加 → TDD で直す"] --> IM
    RW -- tasks/spec/requirements --> BACK["その工程以降の承認を取り消し、凍結を解いてやり直し"]
    RW -- ui --> DRE["UI設計だけ再オープン（他の承認は取り消さない。中断しても ui start で再開できる）"] --> DES
```

### 4.1 承認ゲート（人の承認の中身）

```mermaid
sequenceDiagram
    participant D as 進行役(/dev)
    participant H1 as PreToolUse フック
    participant U as 人
    participant H2 as PostToolUse フック
    participant ST as state.json
    D->>D: state.js trace（advance が「高リスク」で止めたときは4点を見せる）
    D->>H1: AskUserQuestion "[approve:001:spec] …"（answers なし）
    H1->>H1: answers 事前記入・サブエージェントからは拒否。差し戻し直後は拒否。工程/状態・LOCK・トレース・UI設計の未承認・plan の判定を検証
    H1->>U: 質問を表示
    U->>H2: 承認 / 修正 / 差し戻し / 一時中断
    H2->>H2: 「承認」を記録できるか（実装の未完了・review/acceptance の approvalBlocker・plan の planBlocker）。できなければ何も変えない
    H2->>ST: 承認=approved に追加・次工程・凍結・trace.md 更新
    H2->>ST: 差し戻し=1つ前へ・以降の承認を取消（review/acceptance からは rewind_pending）
    H2->>ST: 一時中断=status paused
    H2-->>D: [ai-dev] 結果を通知
    D->>D: 承認ならコミット approve(NNN): 工程
```

### 4.2 implement の TDD ループ（タスクごと）

```mermaid
flowchart LR
    ST["tdd.js status: 依存が終わったタスク"] --> S["tdd.js start T"]
    S --> R["red: テストだけ編集可"]
    R --> RV{"tdd.js red: テストが失敗した? lint は通る?"}
    RV -- いいえ --> R
    RV -- "はい / --waive 理由" --> G["green: 製品コードだけ編集可"]
    G --> GV{"tdd.js green: 通った? テスト未変更?"}
    GV -- いいえ --> G
    GV -. テストが悪い .-> BK["tdd.js back --reason（green・refactor から）"] --> R
    BK -. 製品コードの基準がずれた .-> RB["tdd.js reset-base --reason（back の直後だけ）"] --> R
    GV -- はい --> RF["refactor: テスト編集不可"]
    RF -. テストが悪い .-> BK
    RF --> RFV{"tdd.js refactor: テストと lint が通る?"}
    RFV -- いいえ --> RF
    RFV -- はい --> DN["タスク完了（各段階をコミット）"] --> ST
```

実装の AI は、文書の全文ではなく**タスクの資料**を読む。`tdd.js start` が、対象の要件・AC・SPEC・補足と、計画・UI設計の関係する行、タスクが名指しした章（`plan §1.3` など）を抜き出して表示する。載せなかった章は、行番号つきの目次で示す。もう一度見るときは `tdd.js brief`。

タスクは1機能20個までを目安にする。超えると、`state.js trace` がまとめられそうな組を警告で出す（止めない）。

変えるファイルが重ならないタスクは、別の作業場所（git worktree）で**並べて進める**。上限は `max_parallel`（1 なら並べない）。
- 並べてよいのは、依存が終わっていて、「やること」に plan.md のファイル名があり、ほかと重ならないタスクだけ。`tdd.js status` が示し、`tdd.js start` も同じ条件で断る。
- `start` は、作業場所を機能のブランチの先頭にそろえ、何も変えていない状態でテストが通ることを確かめる（部品のない場所での失敗を、red と取り違えないため）。
- 終わったタスクは「合流待ち」になる。`tdd.js join` が、作業場所の側で本体の最新と合わせ、テストと lint が通ったものだけを本体に入れる。合流するまで「完了」にならず、待っているタスクも始まらない。
- 本体に、git に入っていないファイル（人の作業用のものなど）があっても、並べて始められる。その作業場所には入らない。追跡しているファイルの未コミットの変更があるときは、始められない。
- 状態は本体の `state.json` の1つだけ。書く直前に鍵を取って読み直し、自分のタスクの記録だけを置きかえる。

テストの繰り返しを減らすため、次のように動かす。
- red: `test_file_command` があれば、書いたテストのファイルだけを先に動かす。失敗すれば red とし、通った・動かせない・テストが見つからないときは全部のテストで決める。
- green: 必ず全部のテストを動かす。red を書いたテストだけで確かめたときは、同じ命令が通ることも確かめる。
- refactor: green から何も変わっていなければ（コミットもコマンドも同じ）、テストと lint を省き、「変更なし」と記録する。

検証に通っても、コミットに失敗したら段階は進まない（失敗の回数にも数えない）。原因を直して、同じ命令をもう一度使う。

同じタスクで3回続けて検証に失敗すると止まり、`[retry:NNN]` の質問で人が「続ける」を選ぶまで進めない。

### 4.3 UI設計の流れ（往復型）

```mermaid
flowchart TD
    DS["state.js ui start（requirements を advance で終え、spec の承認前だけ）"] --> B["brief: 目的・端末・好みを質問（最大3回）"]
    B --> E["explore: 2〜3案のモック A/B/C"]
    E --> SEE["人がモックを見る（Chrome 連携 or ブラウザ）"]
    SEE --> PICK{"これでよい?"}
    PICK -- 直す --> RF["refine（最大5往復）"] --> SEE
    PICK -- はい --> FN["finalize: mock.html と ui.md §3〜7"]
    FN --> AP{{"UI設計の承認"}}
    AP -- 差し戻し --> E
    AP -- 一時中断 --> PZ["決定ログにメモ → ui start で再開（再オープン後でも、どの工程でも）"]
    AP -- 承認 --> FZ["凍結。承認されるまで spec 以降の承認・start・advance は止まる"]
```

## 5. ガードレール（フック・スクリプトが強制）

| 対象 | ルール |
| --- | --- |
| 承認 | 記録できるのは PostToolUse フックと、人が開いた管理画面だけ（どちらも `lib/decide.js`）。answers の事前記入・サブエージェントからの質問は拒否 |
| 承認の前提 | 工程・状態の一致、LOCK 範囲、トレースのエラーなし。高リスクの plan は合格した新しい `plan-verdict.md` が必要 |
| 「承認」の記録 | implement は全タスク完了、review は新鮮な機械チェック通過・blocker 解決済み・`review-verdict.md` 合格、acceptance は全項目合格のときだけ。記録できないときは履歴も状態も変えない |
| 自動で進む（`advance`） | 工程・状態・LOCK・トレース・UI設計の承認。plan は判定の合格と鮮度、implement は全タスク完了、review は上の「承認」の条件。plan・review は高リスクなら止まって人の承認へ |
| 差し戻しの直後 | 戻り先（`[rewind:NNN]`）を決めるまで、`advance` も承認の質問も止まる |
| 判定ファイル | `plan-verdict.md` は plan-check、`review-verdict.md` は review だけが書ける。シェルでの書き込みは拒否。記録した中身と違えば信じない。plan の判定は、確かめた時点の plan.md の中身（ハッシュ）と比べ、review の判定は `コミット: <SHA>` 以降のコードの変更と比べて、古ければ通さない |
| 凍結 | 承認済みの成果物は編集不可。直すには人の「差し戻し」が必要。requirements.md は spec の承認まで編集可 |
| LOCK | `EDIT` ブロック外（見出し・章立て・説明）は変更不可。Edit/Write の変更後内容を事前に検証 |
| 自動生成物 | trace.md / acceptance.md / review-checks.md / amendments.md / PATH.md は手編集不可 |
| 状態 | state.json の直接編集・Bash での操作は拒否。state.js の変更系命令は進行役のみ |
| TDD | タスク未開始はコード不可。red はテストのみ、green・refactor は製品コードのみ。3回続けて失敗したら止まる |
| review / acceptance | コードとテストは編集不可 |
| テンプレート原本 | `.ai-dev/templates` は変更不可 |
| push | AI の `git push` は禁止（`git -C x push` なども検出）。git merge 以外で main に入れる書き方も止める。setup.js が deny ルールも設定 |
| 共通の柵 | `.ai-dev/` がないプロジェクトでも効く（push・秘密ファイルなど。`lib/fences.js`） |
| 柵の故障 | 柵の中でエラーが起きた・入力が読めないときは、通さずに止める（fail-closed） |
| 別の作業場所（worktree） | worktree で動く AI は、本体と、その下のほかの worktree のファイルを編集ツールで書けない。シェルでも、本体の `specs/`・`PATH.md`・`.ai-dev/`・柵の設定は書けない。読むことはできる |
| UI設計ゲート | UI設計が未承認の間は spec の承認質問・`state.js start`・`advance` が止まる |

## 6. 承認の4つの答え

| 選択 | 動き |
| --- | --- |
| 承認 | 次工程へ。成果物を凍結し trace.md を更新。`approve(NNN): 工程` でコミット |
| 修正 | 状態は変えず、何を直すか聞いてから再度承認を求める |
| 差し戻し | 1つ前の工程へ戻り、以降の承認を取り消す。review・acceptance からは実装に戻り、戻り先を追加で質問 |
| 一時中断 | status=paused。`state.js note` で中断メモ（done/next/open）を残す |

自由に書いた答えは、「承認」「承認します」のように言い切ったものだけを承認とする。「承認しない」「承認しますが…」「差し戻さない」のような打ち消しや条件つきの答えでは、状態を変えない。

人の判断は成果物の決定ログ（`EDIT:decision-log`）に「日付・決定・理由と没案・決定者」で記録する。機能をまたぐ決定は `docs/decisions.md`。

## 7. リスクの判定（`lib/risk.js`）
- plan の時点は plan.md の「作る・変えるファイル」と plan・spec の中身から、review の時点は main からの差分から判定する。
- 高リスク: ログイン・権限、お金の計算、個人情報・秘密情報、DB の形の変更、外部サービス、動かす環境・CI の設定、依存の追加、AI の設定・フック、10ファイルを超える変更、`config.json` の `risk.high_paths` に書いた場所、変わるファイルが分からないとき、`state.js risk high` で上げたとき。
- 高リスクの承認では、変更の意図と設計の考え方／影響の範囲と元に戻せない操作／テストが壊れてはいけない動きを確かめているか／指摘への対応、の4点を人に見せる。

## 8. review・acceptance
- 機械チェック（`review.js check`）: テスト・lint・カバレッジ（既定 `coverage_min=80`）・ACとテストの対応・TDD記録・未解決指摘 → `review-checks.md`。
- 別の AI のレビュー: `ai-dev:review` が `review.md`（指摘）と `review-verdict.md`（`コミット: <SHA>` と `判定: 合格／不合格`）を書く。
- 指摘の重大度: blocker / major / minor。原因: コード / タスク / 仕様 / 要件 / UI（AI の推奨。戻り先は人が決める）。指摘には同じ失敗を防ぐ仕組みの案を書く。
- 不合格なら `state.js fix` で実装に戻り、`tdd.js add-fix --title … --ac … --prevent …` で修正タスクを足して直す（3回まで。それでもだめなら人に聞く）。
- acceptance: 自動テストで確認した AC の表と、人が触って確認する AC・画面確認項目（VC）を `acceptance.md` に出し、人が1つずつ確認して `state.js verify` で記録する。
- 反映: `state.js pr` が `pr.md` を作る（何のためか、変えた画面と項目、画面の写真、リスク、人に見てほしいところ3つまで、テストと確認の結果、元に戻す方法、使った AI）。push とマージは人。

## 9. 補助機能
- `amend`: 承認済みの上流（ACなど）への後からの差分を、成果物を書き換えず `amendments.md` に記録。review と acceptance が読む。
- `red --waive`: 新しい振る舞いがなく最初から通るタスクだけ、理由付きで red を免除。
- `add-fix`: レビュー指摘ごとに修正タスク `NNN-F-xx` を追加。`--prevent`（同じ失敗を防ぐ仕組み）は必須。`--fix-of` で作った機能では、修正元の機能の AC も指定できる。
- `reset-base`: `back` の直後だけ、製品コードの基準を今の状態に取り直す。
- `sync-templates`: プラグインの新しいテンプレートを準備済みプロジェクトに配る。質問集がなければ置く（あれば上書きしない）。

## 9.5 管理画面（`scripts/panel.js`）
人が自分のターミナルで起動する、このPCだけの画面。承認待ち・ダッシュボード・機能台帳・フロー・レビュー・テスト結果・操作ログ・設定の8つ。

- **お願いと答え:** 画面が開いている間は、AskUserQuestion の承認の質問をフックが止め、AI は `state.js ask <工程>` で画面にお願いして待つ。答えは画面のサーバーだけが `state.json` に書く。確かめる条件（`lib/gate.js`）と記録（`lib/decide.js`）は、ターミナルの質問と同じ部品を使う。画面が閉じたら、お願いは取り消され、ターミナルの質問に戻る。
- **読んだものだけを承認する:** 画面が受け取った文書のハッシュと、答えたときのハッシュが違えば、承認を受け付けない。高リスクの plan・review は、4点を1つずつ確かめるまで承認できない。
- **足したステップ:** 人は、もとからのステップの間に、作業（AI・人）と承認（人）を足せる（`features[id].flow`。`flow_default` はこれから作る機能の標準）。終わるまで、その先の工程の承認・`advance` が止まる。もとからのステップは、柵とスクリプトが確かめる順番なので変えられない。承認の後ろに足したものは次の工程で、ほかはその工程の中で終える。AI の作業が残っている実装の工程では、タスクの合間に文書（.md）だけを書ける（AI への指示のファイルは書けない）。過ぎた所と、受け入れの承認より後ろには足せない。差し戻すと、戻った所から後ろのステップはやり直しになる。
- **守り:** 127.0.0.1 だけで待ち受け、Host・Origin・本文の形を確かめる。鍵は起動ごとに作り、ファイルに書かず、1回だけ使えるリンクでブラウザに渡す。AI が書いた文書は文字としてだけ出し、モックは鍵を読めない枠で開く。AI による起動・部品の直接の実行は柵が止める。
- **残すもの:** 人が書いたコメント（`history[].comment`）、機械チェックの件数とカバレッジ（`check_runs`）、画面から動かしたテスト（`test_runs`）、画面での変更（`events`）。柵が止めた操作は `.git/ai-dev-fences.jsonl` に、道具の名前と理由だけを残す（コマンドの中身は残さない）。

## 10. config.json の主な設定
`test_command` / `test_file_command`（red で書いたテストだけを動かす命令。例 `python -m pytest {files}`。空なら全部のテスト）/ `lint_command` / `coverage_command` / `coverage_runs_tests`（`coverage_command` が `test_command` と同じテストを全部動かし、失敗も伝えるなら `true`。レビューで二重に動かさない）/ `coverage_min`（80）/ `question_context`（AI が質問するときに見る、人が編集できるファイルの場所。既定は `docs/question-context.md`）/ `risk.high_paths`（このアプリで高リスクとする場所）/ `branch_rules`（`feature/{NNN}-{slug}`、`task/{NNN}-T-{xx}`）/ `profiles` / `phase_profiles`。`setup.js detect` が package.json や pyproject.toml から案を自動検出する。

## 11. プロジェクト側に生成されるファイル
```
.ai-dev/{config.json, state.json, templates/}   state.json は gitignore
docs/features.md   機能台帳（複数の機能を作るときだけ。state.js features start で作る）
docs/question-context.md   AI が人に聞くことの一覧（自由に編集できる）
specs/constitution.md
specs/<NNN-slug>/{request, requirements, spec, plan, tasks, review}.md
specs/<NNN-slug>/{plan-verdict, review-verdict}.md   確認役の AI の判定
specs/<NNN-slug>/{ui.md, ui/mock*.html}          画面ありのとき
specs/<NNN-slug>/{trace, review-checks, acceptance, amendments}.md   自動生成
specs/<NNN-slug>/pr.md                           state.js pr が作る PR の説明
PATH.md   state.json から自動生成
```

## 12. 変更の記録
- 2026-11-12: 任意の design（今の ui）の流れ、受け入れ・レビューからの差し戻しで戻り先を人が選ぶ流れを追加。
- 2026-11-22: 他の機能の ID はリンク切れにしない、`tdd.js red` で lint も確かめる、`back` は green・refactor から、レビュー・受け入れは問題があっても質問は出せる（「承認」だけ記録しない）、答えの表記ゆれ、`state.js verify`、`state.js new --fix-of`。
- 2026-12-15: 承認を入口・出口・高リスクだけにした流れ（`advance`・`risk`・`fix`・`pr`、`plan-check`、判定ファイル）に合わせて全体を書き直し。高リスクの plan の承認でも判定を確かめる、plan の判定の鮮度を中身で比べる、差し戻し直後は `advance` と承認の質問を止める、再オープンした UI設計を中断後も再開できる、承認を記録できないときは履歴も状態も変えない、`add-fix` で修正元の AC を受け付ける。
- 2026-12-21: 機能台帳を追加（複数の機能の一覧と順番を、要望書の前に人が承認する。`state.js features`、`[approve:000:features]`）。
- 2026-12-30: 同じテストの繰り返しを減らす（red は `test_file_command`、変更のない refactor は省く、レビューは `coverage_runs_tests`）。
- 2026-12-30: 実装の AI が読む量を減らす（`tdd.js start`・`brief` のタスクの資料）。タスクの数の目安（20個）と、まとめる候補の警告を足す。
- 2026-12-30: 要件・仕様・計画・実装の AI は、constitution の決まりがそのまま当てはまることを人に聞かない。迷うとき・仕様や補足と食い違うときは聞く。
- 2026-12-30: 変えるファイルが重ならないタスクを、別の作業場所で並べて進める（`max_parallel`、`tdd.js join`・`drop`、状態「合流待ち」、`state.json` の鍵）。
- 2026-12-30: タスクを始める前からあった、git に入っていないファイルを、red・green・refactor のコミットに入れない（レビューの機械チェックは、今までどおり止めて人に確かめる）。そのファイルがあっても、タスクを並べて始められる。
- 2026-12-30: 「やること」の `quarters.buildQuarters` のような書き方を、plan の `quarters.py` として読む。`test_file_command`・`coverage_runs_tests` の項目がない古い設定でも、単純な pytest なら同じ省き方をする。準備で pytest-xdist を見つけたら `-n auto` を付ける。
- 2027-01-02: 管理画面を追加（`scripts/panel.js`、`state.js ask`・`step`、`[step:NNN:ID]`、フローに足すステップ、柵が止めた操作の記録）。承認の確認と記録を `lib/gate.js`・`lib/decide.js` に分け、フックと画面で同じものを使う。
- 2027-01-02: 実際の Claude Code で要望から受け入れまで通し、見つかった不具合を直した（実装の最後に足した AI の作業がレビューで行き止まりになる、長い説明文で画面の並びが崩れる、フローの「いまここ」が隠れる、ほか表示）。
- 2027-01-02: 画面のある機能も、UI設計を含めて受け入れまで通した。UI設計の間の札と案内、レビュー・受け入れでの「修正」と「差し戻し」の違いを、画面に出すようにした。
