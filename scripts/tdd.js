#!/usr/bin/env node
// 実装の工程で、1タスクを red → green → refactor の順に進める専用スクリプト。
// 各段階の「検証」は、このスクリプトが config.json の test_command・test_file_command を実際に動かして判定する。
//
//   node tdd.js status               タスクごとの進み具合と、今着手できるタスクを表示する
//   node tdd.js start <タスクID>     タスクを始める（red の段階に入る）
//   node tdd.js brief [タスクID]      タスクの資料（関係する要件・仕様・補足・計画だけの抜き出し）を表示する（start でも表示する）
//   node tdd.js red [--waive 理由]   red を検証する: テストが書かれ、実際に失敗していること → green へ（test_file_command があれば、書いたテストだけを先に動かす。--waive: 既存の成果物を調べるだけで、最初から通ってよいタスク）
//   node tdd.js green                green を検証する: テストが通ること（テストは書き換えていないこと）→ refactor へ
//   node tdd.js refactor             refactor を検証する: テスト（と lint）が通ること → タスク完了（green から変更がなければ省く）
//   node tdd.js reset-base --reason 理由   back の直後だけ、製品コードの基準を今の状態に取り直す
//   node tdd.js back --reason 理由   green・refactor から red に戻る（テストの書き方が悪かったとき）
//   node tdd.js add-fix --title X --ac <AC ID> --prevent Y [--spec <SPEC ID>] [--finding <指摘ID>] [--test <テストのファイル>]
//                                    レビューの指摘を直す修正タスク（<番号>-F-xx）を足す。直し方も red → green → refactor
//                                    --prevent（必須）: 同じ失敗を防ぐ仕組み（足すテスト・自動の確認・決まりの一文）
//                                    --fix-of で作った機能では、元の機能の AC も --ac に指定できる
//
// 検証に通ると、その段階をコミットする（red(…): / green(…): / refactor(…): ）。
const fs = require("fs");
const { spawnSync } = require("child_process");
const c = require("./lib/common");
const tdd = require("./lib/tdd");
const review = require("./lib/review");
const brief = require("./lib/brief");

// エラーを表示して、終了コード 1 で終わる。
function fail(msg) {
  console.error(`[ai-dev] ${msg}`);
  process.exit(1);
}

// 準備済みで、作業中の機能が実装の工程にあることを確かめ、タスクの一覧と設定をまとめて返す。
function setup() {
  const root = c.findProjectRoot(process.cwd());
  if (!root || !fs.existsSync(c.paths(root).config)) fail("このプロジェクトはまだ準備していません（.ai-dev/config.json がありません）。");
  const state = c.loadState(root);
  const f = state.current && state.features[state.current];
  if (!f) fail("作業中の機能がありません。");
  if (f.phase !== "implement" || f.status !== "in_progress") {
    fail(`${state.current} の今の工程は ${c.PHASE_LABELS[f.phase]}（${c.statusLabel(f.status)}）です。実装の工程を始めてから使ってください。`);
  }
  const tasks = tdd.syncState(root, state.current, f);
  return { root, state, f, tasks, config: c.loadConfig(root) || {} };
}

// 着手中のタスクが、指定した段階（red・green・refactor）にあるかを確かめる。違う・3回失敗で止まっているときは止める。
function activeOrFail(ctx, wantStep) {
  const id = tdd.activeTask(ctx.f);
  if (!id) fail("着手中のタスクがありません。node tdd.js start <タスクID> で始めてください。");
  const entry = ctx.f.tdd[id];
  const wants = Array.isArray(wantStep) ? wantStep : [wantStep];
  if (!wants.includes(entry.step)) {
    fail(`${id} は今 ${tdd.STEP_LABELS[entry.step]} の段階です。「${wants.join("・")}」の検証はできません（順番は red → green → refactor です）。`);
  }
  if (entry.stuck) fail(`${id} は3回続けて失敗したので止まっています。AskUserQuestion で「[retry:${c.featureNumber(ctx.state.current)}] ${id} をどうしますか」（options: 続ける／一時中断）と人に聞いてください。`);
  return { id, entry, task: ctx.tasks.find((t) => t.id === id) };
}

// タスクの記録（history）に出来事を足し、失敗が続いた回数を数える（3回で止める）。
function record(entry, event, extra = {}) {
  entry.history.push({ at: new Date().toISOString(), event, ...extra });
  // 同じタスクで3回続けて失敗したら止まる。通ったら数え直す。
  if (event.endsWith("-rejected")) {
    entry.fails = (entry.fails || 0) + 1;
    if (entry.fails >= 3) entry.stuck = true;
  } else if (/^(red|red-waived|red-after-back|green|refactor)$/.test(event)) entry.fails = 0;
}

// タスクのテストと製品コードの、今の内容のハッシュを取る。
function snap(ctx, task) {
  return tdd.snapshot(ctx.root, task.testFiles);
}

// テスト名か本文に入れる ID。「人が確認」の AC は自動テストを書かないので、対象から外す（外した結果なくなったら SPEC、それもなければ確かめない）。
function requiredIds(ctx, task) {
  const manual = new Set(review.listAcs(ctx.root, ctx.state.current).filter((a) => a.manual).map((a) => a.id));
  const acs = task.acs.filter((a) => !manual.has(a));
  return acs.length ? acs : task.specs;
}

// red のコミットの前に lint を確かめる。テストの書式の誤りが green で初めて分かり、back が要る、という遠回りを避ける。
function mustLintAtRed(ctx, entry) {
  const lintCmd = ctx.config.lint_command;
  if (!lintCmd) return;
  console.log(`[ai-dev] lint: ${lintCmd}`);
  const l = tdd.runCommand(ctx.root, lintCmd);
  if (l.broken || l.code !== 0) {
    record(entry, "red-rejected", { lint: l.code });
    save(ctx);
    fail(`lint が通りません。テスト（と、書き足したファイル）の整形・書き方を直してから、もう一度 node tdd.js red を実行してください（red は、lint が通ってから記録します）。
${l.tail}`);
  }
}

// config.json の test_command を返す。空なら止める。
function mustTestCommand(ctx) {
  const cmd = ctx.config.test_command;
  if (!cmd) fail("config.json の test_command が空です。テストの実行コマンドを決めてから進めてください（人に聞く）。");
  return cmd;
}

// テストのコマンドを実行して結果を返す。コマンド自体が動かないときは止める。
function runTests(ctx, label) {
  const cmd = mustTestCommand(ctx);
  console.log(`[ai-dev] ${label}: ${cmd}`);
  const r = tdd.runCommand(ctx.root, cmd);
  if (r.broken) fail(`テストのコマンドを実行できませんでした（${r.error || "コマンドが見つかりません"}）。test_command を確かめてください。\n${r.tail}`);
  return r;
}

// red のテスト: 書いたテストのファイルだけを先に動かし、失敗すれば red とする（test_file_command があるとき）。
// 通った・動かせない・テストが1件も見つからないときは、今までどおり全部のテストで決める。
function runRedTests(ctx, files) {
  const cmd = tdd.fileCommand(ctx.config, files);
  if (cmd) {
    console.log(`[ai-dev] red を検証（書いたテストだけ。失敗するはず）: ${cmd}`);
    const r = tdd.runCommand(ctx.root, cmd);
    if (!r.broken && r.code !== 0 && !/\bno tests? (were |was )?(ran|run|found|collected)\b|collected 0 items/i.test(r.out)) return { ...r, files };
    console.log("[ai-dev] 書いたテストだけでは失敗を確かめられなかったので、全部のテストで確かめます。");
  }
  return runTests(ctx, "red を検証（テストが失敗するはず）");
}

// red を書いたテストだけで確かめたときは、green で同じ命令が通ることも確かめる（命令の誤りによる失敗を、red と取り違えないため）。
function mustFileCommandPass(ctx, entry) {
  const cmd = tdd.fileCommand(ctx.config, entry.red_files || []);
  if (!cmd) return;
  console.log(`[ai-dev] red と同じ命令が通ることを確認: ${cmd}`);
  const r = tdd.runCommand(ctx.root, cmd);
  if (r.broken || r.code !== 0) {
    fail(`全部のテストは通りますが、red で使った命令（test_file_command）が通りません。red の失敗が、テストではなく命令の誤りだったおそれがあります。\n命令: ${cmd}\n命令の誤りなら、.ai-dev/config.json の test_file_command を人に直してもらってください（空にすると、全部のテストで確かめます）。テストが単独で動かないのが原因なら、tdd.js back --reason "…" で直してください。\n${r.tail}`);
  }
}

// 段階をコミットする。失敗したら、ここで止まる（段階を進める前に呼ぶので、段階も失敗の回数も変わらない）。
function commit(ctx, message) {
  for (const args of [["add", "-A"], ["commit", "-q", "--allow-empty", "-m", message]]) {
    const g = spawnSync("git", args, { cwd: ctx.root, encoding: "utf8" });
    if (g.status === 0) continue;
    const why = `${g.stdout || ""}${g.stderr || ""}`.trim() || (g.error && g.error.message) || "理由は表示されませんでした";
    fail(`検証は通りましたが、コミットできませんでした（git ${args[0]}）。段階は進めていません。\n${why}\n原因を直してから、同じ命令をもう一度実行してください。コミット前の自動の確認は飛ばせません。直し方が分からないとき（失敗するテストがあるとコミットできない設定など）は、人に聞いてください。`);
  }
  return `コミットしました: ${message}`;
}

// state.json を保存する。
function save(ctx) {
  c.saveState(ctx.root, ctx.state);
}

// まだ始められない理由になる、先に終わらせるタスク。status と start が同じ答えになるように、両方ここで決める。
//   missing: tasks.md にない（待っても終わらない） / waiting: まだ終わっていない
function unmetDeps(ctx, task) {
  const missing = task.deps.filter((d) => !ctx.f.tdd[d]);
  const waiting = task.deps.filter((d) => ctx.f.tdd[d] && ctx.f.tdd[d].step !== "done");
  return { missing, waiting };
}

// status: タスクごとの段階と、今着手できるタスクを表示する。
function cmdStatus(ctx) {
  console.log(`[ai-dev] ${ctx.state.current} の実装（TDD）`);
  for (const t of ctx.tasks) {
    const e = ctx.f.tdd[t.id];
    const { missing, waiting } = e.step === "pending" ? unmetDeps(ctx, t) : { missing: [], waiting: [] };
    const why = [missing.length && `${missing.join("・")} が tasks.md にないため着手できません`, waiting.length && `${waiting.join("・")} の完了待ち`].filter(Boolean).join("。");
    console.log(`- ${t.id} [${tdd.STEP_LABELS[e.step]}] ${t.title}${why ? `（${why}）` : ""}`);
  }
  const active = tdd.activeTask(ctx.f);
  if (active) return console.log(`着手中: ${active}（${tdd.STEP_LABELS[ctx.f.tdd[active].step]}）`);
  const ready = ctx.tasks.filter((t) => {
    const { missing, waiting } = unmetDeps(ctx, t);
    return ctx.f.tdd[t.id].step === "pending" && !missing.length && !waiting.length;
  });
  if (ready.length) console.log(`着手できるタスク: ${ready.map((t) => t.id).join("・")}`);
  else if (tdd.remaining(ctx.f).length === 0) console.log("すべてのタスクが完了しました。承認の質問に進めます。");
  else console.log("着手できるタスクがありません（依存関係を確かめてください）。");
  save(ctx);
}

// brief: タスクの資料を表示する。ID がなければ着手中のタスク。
function cmdBrief(ctx, id = tdd.activeTask(ctx.f)) {
  const task = ctx.tasks.find((t) => t.id === id);
  if (!task) fail(`${id || "(指定なし)"} という タスクはありません。node tdd.js brief <タスクID> で指定してください。`);
  console.log(brief.build(ctx.root, ctx.state.current, task, ctx.f.tdd[id].fix));
}

// start: タスクを始める（依存するタスクが終わっているかを確かめ、今のファイルを基準として記録し、red に入る）。
function cmdStart(ctx, id) {
  const task = ctx.tasks.find((t) => t.id === id);
  if (!task) fail(`${id || "(指定なし)"} という タスクは tasks.md にありません。`);
  const active = tdd.activeTask(ctx.f);
  if (active) fail(`${active} がまだ終わっていません（${tdd.STEP_LABELS[ctx.f.tdd[active].step]}）。1つずつ進めてください。`);
  const entry = ctx.f.tdd[id];
  if (entry.step === "done") fail(`${id} はもう完了しています。`);
  const { missing, waiting } = unmetDeps(ctx, task);
  if (missing.length) fail(`${id} は始められません。先に終わらせるタスク ${missing.join("・")} が tasks.md にありません（番号の誤りか、タスクの抜けです。tasks.md は凍結されているので、直すには人が「差し戻し」を選ぶ必要があります）。`);
  if (waiting.length) fail(`${id} は ${waiting.join("・")} が終わってからです。`);
  mustTestCommand(ctx);
  entry.base = snap(ctx, task);
  entry.step = "red";
  record(entry, "start");
  save(ctx);
  const ids = requiredIds(ctx, task);
  console.log(`[ai-dev] ${id} を始めました。red の段階です: 失敗するテストだけを書いてください（製品コードは書けません）。`);
  console.log(`  やること: ${task.title}\n  対象: ${[...task.acs, ...task.specs].join("・") || "-"}\n  テストのファイル: ${task.testFiles.join("・") || "（tasks.md に指定なし）"}\n  ${ids.length ? `テスト名か本文に ${ids.join("・")} を含めてください。` : "テストに含める ID はありません（対象は「人が確認」の AC だけです）。"}`);
  // 資料が作れなくても、タスクは始められるようにする（そのときは元の文書を読む）。
  try {
    console.log("");
    cmdBrief(ctx, id);
  } catch (err) {
    console.log(`[ai-dev] タスクの資料を作れませんでした（${err.message}）。specs/${ctx.state.current}/ の文書を読んでください。`);
  }
}

// red: テストだけが書かれ、実際に失敗することを確かめてコミットし、green へ進める（--waive・back のあとの例外も扱う）。
function cmdRed(ctx, args) {
  const { id, entry, task } = activeOrFail(ctx, "red");
  const now = snap(ctx, task);
  const src = tdd.changed(entry.base.src, now.src);
  const lastEv = [...entry.history].reverse().find((h) => ["start", "red", "red-waived", "back"].includes(h.event));
  const backHint = lastEv && lastEv.event === "back" ? "\n（back のあとは、back の時点の製品コードが基準です。製品コードは元に戻さず、テストだけを直してください。戻したり退避したりすると、検証がずれます）" : "";
  if (src.length) fail(`red の間は製品コードを変えられません。次のファイルを元に戻してください（テストのためのヘルパーは tests/ などに置きます）:\n- ${src.join("\n- ")}${backHint}`);
  const tests = tdd.changed(entry.base.tests, now.tests).filter((p) => now.tests[p]);
  const wi0 = args.indexOf("--waive");
  const waive0 = wi0 >= 0 ? (args[wi0 + 1] || "").trim() : "";
  // 文書の記録だけのタスク（テストのファイルも、確かめる AC・SPEC もない）は、テストなしで red を免除できる（理由は記録とコミットに残る）。
  const docOnly = task.testFiles.length === 0 && requiredIds(ctx, task).length === 0;
  if (tests.length === 0 && !(docOnly && waive0)) {
    fail(`テストが書かれていません。このタスクのテストを書いてから検証してください。${docOnly ? '\n（このタスクは文書の記録だけで、テストのファイルも対象の AC・SPEC もありません。テストなしで進めるなら node tdd.js red --waive "理由" で免除できます）' : ""}`);
  }
  const body = tests.map((p) => fs.readFileSync(`${ctx.root}/${p}`, "utf8")).join("\n");
  const ids = requiredIds(ctx, task);
  const missing = ids.filter((x) => !c.mentionsId(body, x));
  if (missing.length) fail(`書いたテストに、対象の ID が入っていません: ${missing.join("・")}\n（AC とテストの対応を確かめるため、テスト名か本文に ID を入れます）`);

  const wi = args.indexOf("--waive");
  const waive = wi >= 0 ? (args[wi + 1] || "").trim() : "";
  if (wi >= 0 && !waive) fail('--waive には理由が必要です: node tdd.js red --waive "なぜ最初から通るのか"');
  const r = runRedTests(ctx, tdd.runnableTests(tests, task.testFiles));
  delete entry.red_files;
  if (r.code === 0 && waive) {
    // 既存の成果物を調べるだけのタスク。red は免除し、理由を記録に残す。
    mustLintAtRed(ctx, entry);
    const msg = commit(ctx, `red(${id}): ${task.title}（red 免除: ${waive}）`);
    entry.tests = now.tests;
    entry.step = "green";
    record(entry, "red-waived", { exit: r.code, tests, reason: waive });
    save(ctx);
    return console.log(`${r.tail}\n[ai-dev] red を免除しました（理由: ${waive}）（この記録は review-checks.md の「TDD の例外の記録」に載り、レビューで確かめられます）。${msg}\n[ai-dev] 新しい振る舞いがないので、そのまま node tdd.js green → refactor で進めてください。`);
  }
  // back のあと（green で製品コードがあるため）直したテストは最初から通ってよい。red は最初の回で確認済み。
  const afterBack = [...entry.history].reverse().find((h) => ["start", "red", "red-waived", "back"].includes(h.event));
  if (r.code === 0 && afterBack && afterBack.event === "back") {
    mustLintAtRed(ctx, entry);
    const msg = commit(ctx, `red(${id}): ${task.title}（back 後のテスト修正）`);
    entry.tests = now.tests;
    entry.step = "green";
    record(entry, "red-after-back", { exit: r.code, tests });
    save(ctx);
    return console.log(`${r.tail}
[ai-dev] back のあとのテスト修正を確認しました（red は最初の回で確認済み）。${msg}
[ai-dev] green の段階です: node tdd.js green で検証してください。`);
  }
  if (r.code === 0) {
    record(entry, "red-rejected", { exit: r.code });
    save(ctx);
    fail(`書いたテストが、最初から通ってしまいました。\n  何が起きたか: TDD では、まず「まだ実現していないこと」を確かめるテストを書き、失敗するのを見てから作ります（red）。このテストは今のコードで通るので、何も確かめられていません。\n  どうするか: (1) まだ無い振る舞いを確かめるテストに直す。(2) 既存の成果物を調べるだけのタスクなら、node tdd.js red --waive "理由" で免除する（理由は記録に残ります）。\n${r.tail}`);
  }
  mustLintAtRed(ctx, entry);
  const msg = commit(ctx, `red(${id}): ${task.title}`);
  entry.tests = now.tests;
  if (r.files) entry.red_files = r.files;
  entry.step = "green";
  record(entry, "red", { exit: r.code, tests });
  save(ctx);
  console.log(`${r.tail}\n[ai-dev] red を確認しました（テストは失敗: 終了コード ${r.code}）。${msg}\n[ai-dev] green の段階です: テストを通す最小限のコードを書いてください（テストは書き換えられません）。`);
}

// red のときからテストが変わっていないかを確かめる。変わっていれば止める。
function testsUnchanged(ctx, entry, task) {
  const now = snap(ctx, task);
  const diff = tdd.changed(entry.tests, now.tests);
  if (diff.length) {
    fail(`テストが red のときから変わっています。green・refactor の間はテストを書き換えられません。\n- ${diff.join("\n- ")}\nテストを直す必要があるなら、green・refactor の段階で node tdd.js back --reason "…" で red に戻ってください。`);
  }
}

// green: テストを変えずに、テストと lint が通ることを確かめてコミットし、refactor へ進める。
function cmdGreen(ctx) {
  const { id, entry, task } = activeOrFail(ctx, "green");
  testsUnchanged(ctx, entry, task);
  const before = snap(ctx, task);
  const r = runTests(ctx, "green を検証（テストが通るはず）");
  if (r.code !== 0) {
    record(entry, "green-rejected", { exit: r.code });
    save(ctx);
    fail(`テストがまだ通りません（終了コード ${r.code}）。コードを直してもう一度検証してください。\n${r.tail}`);
  }
  const lintCmd = ctx.config.lint_command;
  if (lintCmd) {
    console.log(`[ai-dev] lint: ${lintCmd}`);
    const l = tdd.runCommand(ctx.root, lintCmd);
    if (l.broken || l.code !== 0) {
      record(entry, "green-rejected", { lint: l.code });
      save(ctx);
      fail(`lint が通りません。コードを直してください。テスト側（整形など）が原因なら、node tdd.js back --reason "…" で red に戻って直せます。
${l.tail}`);
    }
  }
  mustFileCommandPass(ctx, entry);
  const msg = commit(ctx, `green(${id}): ${task.title}`);
  // 確かめた中身とコミットした中身が同じときだけ、refactor で省けるように印を残す（コミット前の自動整形などで変わったら残さない）。
  const after = snap(ctx, task);
  const same = !tdd.changed(before.src, after.src).length && !tdd.changed(before.tests, after.tests).length;
  entry.verified = same ? tdd.verifiedMark(ctx.root, ctx.config) : null;
  entry.step = "refactor";
  record(entry, "green", { exit: r.code });
  save(ctx);
  console.log(`${r.tail}\n[ai-dev] green を確認しました。${msg}\n[ai-dev] refactor の段階です: 重複や分かりにくさを整えてください（振る舞いとテストは変えません）。整えることがなければ、そのまま node tdd.js refactor を実行してください。`);
}

// refactor: テストを変えずに、テストと lint が通ることを確かめてコミットし、タスクを完了にする。
// green で確かめたときから何も変わっていなければ、同じ確認になるので、テストと lint は省く。
function cmdRefactor(ctx) {
  const { id, entry, task } = activeOrFail(ctx, "refactor");
  testsUnchanged(ctx, entry, task);
  if (entry.verified && entry.verified === tdd.verifiedMark(ctx.root, ctx.config)) {
    const msg = commit(ctx, `refactor(${id}): ${task.title}（変更なし）`);
    return finishTask(ctx, id, entry, { exit: 0, unchanged: true }, `[ai-dev] green のあと何も変わっていないので、テストと lint は省きました。\n[ai-dev] ${id} が完了しました。${msg}`);
  }
  const r = runTests(ctx, "refactor を検証（テストが通るはず）");
  if (r.code !== 0) {
    record(entry, "refactor-rejected", { exit: r.code });
    save(ctx);
    fail(`整えたあとテストが通りません（終了コード ${r.code}）。振る舞いを変えずに直してください。\n${r.tail}`);
  }
  const lint = ctx.config.lint_command;
  if (lint) {
    console.log(`[ai-dev] lint: ${lint}`);
    const l = tdd.runCommand(ctx.root, lint);
    if (l.broken || l.code !== 0) {
      record(entry, "refactor-rejected", { lint: l.code });
      save(ctx);
      fail(`lint が通りません。直してもう一度検証してください。\n${l.tail}`);
    }
  }
  const msg = commit(ctx, `refactor(${id}): ${task.title}`);
  finishTask(ctx, id, entry, { exit: r.code }, `${r.tail}\n[ai-dev] ${id} が完了しました。${msg}`);
}

// タスクを完了にして記録し、残りのタスクを表示する。
function finishTask(ctx, id, entry, extra, text) {
  delete entry.verified;
  entry.step = "done";
  record(entry, "refactor", extra);
  save(ctx);
  const left = tdd.remaining(ctx.f);
  console.log(`${text}\n[ai-dev] ${left.length ? `残りのタスク: ${left.join("・")}` : "すべてのタスクが完了しました。"}`);
}

// back: 理由を記録して、green・refactor から red に戻す（テストを直すため）。
function cmdBack(ctx, args) {
  const i = args.indexOf("--reason");
  const reason = i >= 0 ? (args[i + 1] || "").trim() : "";
  if (!reason) fail('理由が必要です: node tdd.js back --reason "なぜテストを直すのか"');
  const { id, entry, task } = activeOrFail(ctx, ["green", "refactor"]);
  entry.base = snap(ctx, task);
  delete entry.tests;
  delete entry.verified;
  entry.step = "red";
  record(entry, "back", { reason });
  save(ctx);
  console.log(`[ai-dev] ${id} を red に戻しました（理由: ${reason}）（この記録は review-checks.md の「TDD の例外の記録」に載り、レビューで確かめられます）。テストだけを直して node tdd.js red を実行してください（製品コードは戻さない・退避しない。直したテストは最初から通ってかまいません。red は最初の回で確認済みとして扱います）。`);
}

// back の直後（red に戻って、まだテストを直していない間）だけ、製品コードの基準を今の状態に取り直す。
// back 時点の製品コードが整形などで変わって red が進められなくなったときの出口。理由は記録に残る。
function cmdResetBase(ctx, args) {
  const i = args.indexOf("--reason");
  const reason = i >= 0 ? (args[i + 1] || "").trim() : "";
  if (!reason) fail('理由が必要です: node tdd.js reset-base --reason "なぜ基準を取り直すのか"');
  const { id, entry, task } = activeOrFail(ctx, "red");
  const last = [...entry.history].reverse().find((h) => ["start", "red", "red-waived", "back", "rebase", "reset-base"].includes(h.event));
  if (!last || !["back", "rebase", "reset-base"].includes(last.event)) fail("reset-base は back で red に戻った直後だけ使えます（最初の red では製品コードを変えられません）。");
  const now = snap(ctx, task);
  const files = tdd.changed(entry.base.src, now.src);
  entry.base.src = now.src;
  record(entry, "reset-base", { reason, files });
  save(ctx);
  console.log(`[ai-dev] ${id} の製品コードの基準を取り直しました（理由: ${reason}）（この記録は review-checks.md の「TDD の例外の記録」に載り、レビューで確かめられます）。変わったファイル: ${files.join("・") || "なし"}
[ai-dev] 続けて node tdd.js red を実行してください。`);
}

// add-fix: レビューなどの指摘を直す修正タスク（NNN-F-xx）を足す。
function cmdAddFix(ctx, args) {
  const opt = { ac: [], spec: [], test: [] };
  for (let i = 0; i < args.length; i += 2) {
    const k = (args[i] || "").replace(/^--/, "");
    const v = args[i + 1] || "";
    if (k === "title" || k === "finding" || k === "prevent") opt[k] = v;
    else if (["ac", "spec", "test"].includes(k)) opt[k].push(...v.split(/[,、\s]+/).filter(Boolean));
    else fail(`知らないオプションです: ${args[i]}`);
  }
  if (!opt.title) fail("--title（直すこと）が必要です。");
  if (/Program Files[\\/]Git/i.test(opt.title)) fail('--title に、Git Bash がパスと勘違いして変換した文字（"C:/Program Files/Git/…"）が入っています。先頭が / の語（例 /assets）を含むときは、MSYS_NO_PATHCONV=1 を付けて実行するか、PowerShell で実行してください。');
  if (!opt.prevent) fail("--prevent（同じ失敗を防ぐ仕組み: 足すテスト・自動の確認・決まりの一文）が必要です。");
  if (opt.ac.length === 0 && opt.spec.length === 0) fail("--ac か --spec（どの AC・SPEC に関わる修正か）が必要です。");
  // 自分の requirements.md の AC と、--fix-of で作った機能なら元の機能の AC を受け付ける（トレースも他の機能の ID はリンク切れにしない）。
  const parent = ctx.f.fix_of;
  const known = new Set([ctx.state.current, parent].filter(Boolean).flatMap((fid) => review.listAcs(ctx.root, fid).map((a) => a.id)));
  const bad = opt.ac.filter((a) => !known.has(a));
  if (bad.length) fail(`requirements.md にない AC です: ${bad.join("・")}${parent ? `（${ctx.state.current} と修正元 ${parent} の requirements.md を見ました）` : ""}`);
  mustTestCommand(ctx);
  const n = Math.max(0, ...Object.keys(ctx.f.tdd).filter((k) => ctx.f.tdd[k].fix).map((k) => Number(k.split("-F-")[1])));
  const id = `${c.featureNumber(ctx.state.current)}-F-${String(n + 1).padStart(2, "0")}`;
  ctx.f.tdd[id] = { step: "pending", history: [], fix: { title: opt.title, acs: opt.ac, specs: opt.spec, finding: opt.finding || "", prevent: opt.prevent, testFiles: opt.test } };
  save(ctx);
  console.log(`[ai-dev] 修正タスク ${id} を足しました（${opt.title}）。node tdd.js start ${id} で、red から始めてください。`);
}

const [cmd, ...args] = process.argv.slice(2);
const ctx = setup();
if (cmd === "status") cmdStatus(ctx);
else if (cmd === "start") cmdStart(ctx, args[0]);
else if (cmd === "brief") cmdBrief(ctx, args[0]);
else if (cmd === "red") cmdRed(ctx, args);
else if (cmd === "green") cmdGreen(ctx);
else if (cmd === "refactor") cmdRefactor(ctx);
else if (cmd === "back") cmdBack(ctx, args);
else if (cmd === "reset-base") cmdResetBase(ctx, args);
else if (cmd === "rebase") fail('tdd.js rebase は reset-base に改名しました（git rebase とは別の操作です）: node tdd.js reset-base --reason "…"');
else if (cmd === "add-fix") cmdAddFix(ctx, args);
else fail("使い方: tdd.js status | start <タスクID> | brief [タスクID] | red [--waive 理由] | green | refactor | back --reason 理由 | reset-base --reason 理由 | add-fix --title X --ac <AC ID> --prevent Y");
