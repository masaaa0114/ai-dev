#!/usr/bin/env node
// /dev が状態を更新するための専用スクリプト。承認を書く命令はない（承認はフックだけが記録する）。
//
//   node state.js show                 今の状態と、成果物のチェック結果を表示する
//   node state.js features             機能台帳（docs/features.md）の問題・承認・進み具合と、次に作る機能を表示する（問題があれば終了コード 1）
//   node state.js features start       機能台帳のテンプレートをコピーする（複数の機能を作るとき、要望書の前に使う）
//   node state.js new <slug> [--fix-of <機能ID>]   機能を作る（番号を振り、機能ブランチを作り、要望書のテンプレートをコピーする）。
//                                      --fix-of: 受け入れ済みの機能の不具合を直す機能。要望書に修正元・背景・決定ログの下書きが入る
//   node state.js start                今の工程を始める（テンプレートをコピーして「作業中」にする）
//   node state.js note --done X --next Y [--open Q]...   中断メモを残す
//   node state.js switch <機能ID>      作業する機能を切り替える
//   node state.js rewind <工程|ui> --reason X   人が「差し戻し」を選んだ直後に、戻り先の工程を指定して戻す
//   node state.js amend <対象ID> --note X --reason Y   承認済みの上流（AC など）への後からの差分を amendments.md に記録する
//   node state.js ui start             UI設計の流れを始める（requirements を advance で終え、今の工程が spec のときだけ）。
//                                      中断していた UI設計（差し戻しで再オープンしたものも含む）の再開は、どの工程でもできる
//   node state.js verify <ID> pass|fail [--reason 理由]   （受け入れの工程）人が確認する AC・画面確認の項目の結果を記録し、acceptance.md に反映する
//   node state.js request-check        要望書に、空の欄（やりたいこと・背景）や、あいまいな言葉・未決の言葉が残っていないかを確かめる（あれば終了コード 1）
//   node state.js questions [request|ui|plan]   質問集の場所と、まだ人に聞いていない質問を表示する（残っていれば終了コード 1）
//   node state.js trace                今の工程の時点でトレースを確かめ、specs/<機能ID>/trace.md を作る（問題があれば終了コード 1）
//   node state.js advance              人の承認がいらない工程（requirements・低リスクの plan・tasks・implement・低リスクの review）を、機械の確認が通れば次へ進める
//   node state.js risk [high --reason X]   今の変更のリスク（高・低）を表示する。high で上げられる（下げられない）
//   node state.js fix                  レビューで不合格のとき、人を待たずに実装へ戻る（3回まで）
//   node state.js pr                   受け入れの承認のあと、PR の説明（specs/<機能ID>/pr.md）を作る
//   node state.js ask <工程|ui|features|rewind|retry <タスクID>|step <ID>> [--note 一言] [--intent X --impact X --tests X --findings X] [--wait 秒]
//                                      人が開いている管理画面に、承認をお願いして、答えを待つ（答えを書く命令ではない）。高リスクの plan・review は4点が要る
//   node state.js step <ID> [--note X] 人がフローに足した、AI の作業のステップを、終わったものとして記録する
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const c = require("./lib/common");
const { render, checkLock } = require("./lib/lock");
const trace = require("./lib/trace");
const tdd = require("./lib/tdd");
const review = require("./lib/review");
const amend = require("./lib/amend");
const risk = require("./lib/risk");
const verdict = require("./lib/verdict");
const { checkRequestDoc } = require("./lib/request-check");
const questions = require("./lib/questions");
const features = require("./lib/features");
const flow = require("./lib/flow");
const asks = require("./lib/asks");

// エラーを表示して、終了コード 1 で終わる。
function fail(msg) {
  console.error(`[ai-dev] ${msg}`);
  process.exit(1);
}

// プロジェクトの場所を探す。準備していない（config.json がない）ときは止める。
function requireRoot() {
  const root = c.findProjectRoot(process.cwd());
  if (!root || !fs.existsSync(c.paths(root).config)) fail("このプロジェクトはまだ準備していません（.ai-dev/config.json がありません）。");
  return root;
}

// 作業中の機能を返す。ないときは止める。
function currentFeature(root, state) {
  const f = state.current && state.features[state.current];
  if (!f) fail("作業中の機能がありません。state.js new <slug> で作ってください。");
  return f;
}

// 工程の成果物のテンプレートを specs/<機能ID>/ にコピーする（{{NNN}}・{{feature}} を埋める）。すでにあればそのまま。コピー先を返す。
function copyTemplate(root, featureId, phase) {
  const file = c.PHASE_FILES[phase];
  if (!file) return null;
  const dest = path.join(root, "specs", featureId, file);
  if (fs.existsSync(dest)) return dest;
  const tpl = path.join(c.paths(root).templates, file);
  if (!fs.existsSync(tpl)) fail(`テンプレート .ai-dev/templates/${file} がありません。`);
  const text = render(fs.readFileSync(tpl, "utf8"), { NNN: c.featureNumber(featureId), feature: featureId });
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, text);
  return dest;
}

// 受け入れ済みの機能で見つかった不具合を直す機能の、要望書の下書き。背景・補足・決定ログだけを書く（「やりたいこと」は人が書く欄）。
function seedFixRequest(text, parent) {
  const today = new Date().toISOString().slice(0, 10);
  const num = parent.slice(0, 3);
  const put = (tag, body) => {
    const re = new RegExp(String.raw`(<!-- EDIT:${tag} -->)(\r?\n)(<!-- /EDIT:${tag} -->)`);
    return text.replace(re, (m, open, eol, close) => `${open}${eol}${body.split("\n").join(eol)}${eol}${close}`);
  };
  text = put("background", `機能 ${parent} は受け入れまで完了していて、実装に戻せない。その受け入れ（または使い始めてから）で見つかった不具合を、この機能で直す。見つかった内容・原因・再現の手順は、ここに書く。`);
  text = put(
    "notes",
    `- 修正元：${parent}。その UI設計（ui.md。古い機能は design.md）・requirements.md は参照してよい。\n- 他の機能の ID（例：${num}-DSG-03）は、トレースがリンクを確かめない。本文には、そのまま書いても、「${num} の ui.md の DSG-03」のように書いてもよい。\n- 直したあとの確認は、元の機能の受け入れ項目（人が確認する AC・画面確認）のうち、関係するものをやり直す。`,
  );
  const row = `| ${today} | 機能 ${parent} の不具合を、新しい機能として直す | 受け入れ済みで実装に戻せないため（state.js new --fix-of ${parent}） | 進行役 |`;
  const re = new RegExp(String.raw`(\| --- \| --- \| --- \| --- \|)(\r?\n)(<!-- /EDIT:decision-log -->)`);
  return text.replace(re, (m, head, eol, close) => `${head}${eol}${row}${eol}${close}`);
}

const MAX_FEATURE = 999;

// new: 新しい機能を作る。番号を振り、state.json に登録し、要望書をコピーして、機能ブランチを作る。
function cmdNew(root, slug, fixOf) {
  if (!slug || !/^[a-z0-9][a-z0-9-]*$/.test(slug)) fail("slug は英小文字・数字・ハイフンで指定してください（例: login）。");
  const state = c.loadState(root);
  if (fixOf && !state.features[fixOf]) fail(`--fix-of の機能 ${fixOf} がありません（node state.js show で ID を確かめてください）。`);
  // 機能台帳を使っているなら、承認済みの台帳にあり、依存が終わっている機能だけを作れる。不具合を直す機能は、台帳になくてよい。
  const why = fixOf ? null : features.newBlocker(root, state, slug);
  if (why) fail(why);
  const used = new Set(Object.keys(state.features).map(c.featureNumber));
  const specs = c.paths(root).specs;
  if (fs.existsSync(specs)) for (const d of fs.readdirSync(specs)) if (/^\d{3}-/.test(d)) used.add(d.slice(0, 3));
  // ID は再利用しないので、使われた番号の最大値の次にする。
  const max = Math.max(0, ...[...used].map(Number));
  // 番号は 3 けた。承認の質問やトレースが 3 けたの番号しか読めないので、1000 番は作る前に断る。
  if (max >= MAX_FEATURE) fail(`機能の番号が上限（${MAX_FEATURE}）に達しているため、新しい機能を作れません（番号は 3 けたで、使った番号は再利用しません）。続けるには、人がプロジェクトを分けるかを決めてください。`);
  const id = `${String(max + 1).padStart(3, "0")}-${slug}`;
  state.features[id] = { phase: "request", status: "in_progress", approved: [], resume_note: null, history: [], created_at: new Date().toISOString() };
  if ((state.flow_default || []).length) state.features[id].flow = structuredClone(state.flow_default);
  state.current = id;
  const dest = copyTemplate(root, id, "request");
  if (fixOf) {
    state.features[id].fix_of = fixOf;
    fs.writeFileSync(dest, seedFixRequest(fs.readFileSync(dest, "utf8"), fixOf));
  }
  const config = c.loadConfig(root);
  const rule = (config.branch_rules && config.branch_rules.feature) || "feature/{NNN}-{slug}";
  const branch = rule.replace("{NNN}", id.slice(0, 3)).replace("{slug}", slug);
  state.features[id].branch = branch;
  c.saveState(root, state);

  const g = spawnSync("git", ["switch", "-c", branch], { cwd: root, encoding: "utf8" });
  const branchMsg = g.status === 0 ? `機能ブランチ ${branch} を作りました。` : `機能ブランチ ${branch} を作れませんでした: ${(g.stderr || "").trim()}`;
  console.log(`[ai-dev] 機能 ${id} を作りました。要望書: ${c.relFromRoot(root, dest)}\n[ai-dev] ${branchMsg}`);
}

// features: 機能台帳を作る（start）、または、台帳の問題・承認・進み具合と、次に作る機能を表示する。
function cmdFeatures(root, sub) {
  if (sub && sub !== "start") fail("使い方: state.js features [start]");
  const text = features.read(root);
  if (sub === "start") {
    if (text) return console.log(`[ai-dev] 機能台帳 ${features.REL} はすでにあります。`);
    const dest = path.join(root, features.REL);
    if (fs.existsSync(dest)) fail(`${features.REL} に、ai-dev のひな形でない文書があります。上書きしません。人に、名前を変えるかを聞いてください。`);
    const tpl = path.join(c.paths(root).templates, "features.md");
    if (!fs.existsSync(tpl)) fail("テンプレート .ai-dev/templates/features.md がありません。setup.js sync-templates で届けてください。");
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(tpl, dest);
    return console.log(`[ai-dev] 機能台帳 ${features.REL} を作りました。`);
  }
  if (!text) return console.log("[ai-dev] 機能台帳はありません（機能が1つだけなら、なくてかまいません）。");
  const state = c.loadState(root);
  const { items, errors } = features.check(root, text);
  for (const it of items) {
    const id = features.findId(state, it.slug);
    const now = id ? `${id} ${c.PHASE_LABELS[state.features[id].phase]}・${c.statusLabel(state.features[id].status)}` : "まだ作っていない";
    console.log(`- ${it.slug}: ${it.goal}（依存: ${it.deps.join("・") || "なし"}）… ${now}`);
  }
  if (errors.length) fail(`機能台帳に、直すところが ${errors.length}件あります。\n- ${errors.join("\n- ")}`);
  if (!features.isApproved(state, text)) return console.log("[ai-dev] 機能台帳: 未承認（または承認のあとに変わった）。人の承認を求めてください。");
  const next = features.nextItem(state, items);
  console.log(`[ai-dev] 機能台帳: 承認済み。${next ? `次に作る機能: ${next.slug}` : "今すぐ作り始められる機能はありません。"}`);
}

// start: 今の工程を始める。成果物のテンプレートをコピーし、implement なら TDD のタスク、acceptance なら acceptance.md を用意する。
function cmdStart(root) {
  const state = c.loadState(root);
  const f = currentFeature(root, state);
  if (!c.IMPLEMENTED.includes(f.phase)) fail(`${c.PHASE_LABELS[f.phase]} の工程は、この版の ai-dev ではまだ作られていません。`);
  if (f.phase === "spec" && c.uiPending(f)) fail("UI設計が未承認です。先に UI設計の流れを承認してください（/ai-dev:ui）。");
  const dest = copyTemplate(root, state.current, f.phase);
  f.status = "in_progress";
  let extra = "";
  if (f.phase === "implement") {
    // タスクごとの TDD の進み具合を、承認済みの tasks.md から用意する（再開のときは進み具合を残す）。
    const tasks = tdd.syncState(root, state.current, f);
    if (tasks.length === 0) fail("tasks.md にタスクがありません。");
    extra = `タスク ${tasks.length}件。node "<scripts>/tdd.js" status で進め方を確かめ、タスクごとに red → green → refactor で進めます。`;
  }
  if (f.phase === "review") extra = `機械チェックは node "<scripts>/review.js" check です。`;
  if (f.phase === "acceptance") {
    // 受け入れの証跡（acceptance.md）を、レビューの機械チェックの結果から作る。
    const fresh = review.checkFresh(root, f);
    if (!fresh.ok) fail(`受け入れを始められません: ${fresh.reason}`);
    f.acceptance_checks = {}; // 受け入れをやり直すときは、前回の確認結果を引き継がない
    const a = review.writeAcceptance(root, state.current, f);
    extra = `自動テストで確かめる AC ${a.auto.length}件・人が確認する AC ${a.manual.length}件・画面確認の項目 ${a.visual.length}件。${c.relFromRoot(root, a.dest)} を作りました。`;
  }
  c.saveState(root, state);
  console.log(`[ai-dev] ${state.current} の${c.PHASE_LABELS[f.phase]}を始めました。${dest ? "成果物: " + c.relFromRoot(root, dest) : ""}${extra}`);
}

// UI設計の流れを始める（または中断から再開する）。承認の記録はフック（post-tool.js）が行う。
function cmdUi(root, args) {
  if (args[0] !== "start") fail("使い方: state.js ui start");
  const state = c.loadState(root);
  const f = currentFeature(root, state);
  if (f.ui && f.ui.status === "approved") fail("UI設計はすでに承認済みです。直すには、人が差し戻しで ui を戻り先に選ぶ必要があります。");
  // 新しく始められるのは spec の工程（requirements を advance で終えたあと、spec の承認の前）だけ。
  // すでに始まっている UI設計（中断中、または差し戻しで再開したもの）は、どの工程でも再開できる（再開できないと、ほかの承認も止まったまま詰む）。
  if (!f.ui && f.phase !== "spec") fail("UI設計は、requirements を終えて今の工程が spec のとき（spec の承認の前）にだけ始められます。");
  const id = state.current;
  const tplDir = c.paths(root).templates;
  const name = c.featureFile(root, id, "ui.md");
  const dest = path.join(root, "specs", id, name);
  if (!fs.existsSync(dest)) {
    const tpl = path.join(tplDir, name);
    if (!fs.existsSync(tpl)) {
      fs.mkdirSync(tplDir, { recursive: true });
      fs.copyFileSync(path.join(__dirname, "..", "templates", name), tpl);
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, render(fs.readFileSync(tpl, "utf8"), { NNN: c.featureNumber(id), feature: id }));
  }
  fs.mkdirSync(path.join(root, "specs", id, c.featureFile(root, id, "ui")), { recursive: true });
  f.ui = { status: "in_progress", started_at: (f.ui && f.ui.started_at) || new Date().toISOString(), approved_at: null };
  c.saveState(root, state);
  console.log(`[ai-dev] ${id} の UI設計の流れを始めました。成果物: specs/${id}/${name}`);
}

// note: 中断メモ（やったこと・次にやること・未解決の質問）を残す。
function cmdNote(root, args) {
  const state = c.loadState(root);
  const f = currentFeature(root, state);
  const note = { done: "", next: "", open_questions: [] };
  for (let i = 0; i < args.length; i += 2) {
    const v = args[i + 1] || "";
    if (args[i] === "--done") note.done = v;
    else if (args[i] === "--next") note.next = v;
    else if (args[i] === "--open") note.open_questions.push(v);
    else fail(`知らないオプションです: ${args[i]}`);
  }
  f.resume_note = note;
  c.saveState(root, state);
  console.log(`[ai-dev] ${state.current} に中断メモを残しました。`);
}

// switch: 作業する機能を切り替える。
function cmdSwitch(root, id) {
  const state = c.loadState(root);
  if (!state.features[id]) fail(`${id} はありません。`);
  state.current = id;
  c.saveState(root, state);
  console.log(`[ai-dev] 作業する機能を ${id} にしました。`);
}

// trace: 今の工程の時点でトレースを確かめ、trace.md を作る。問題があれば終了コード 1。
function cmdTrace(root) {
  const state = c.loadState(root);
  const f = currentFeature(root, state);
  const r = trace.traceFeature(root, state.current, f.phase);
  if (!r) return console.log(`[ai-dev] ${c.PHASE_LABELS[f.phase]}の工程では、トレースで確かめるものはまだありません。`);
  const dest = trace.writeTraceMd(root, state.current, f.phase, r);
  console.log(`[ai-dev] トレース（${c.PHASE_LABELS[f.phase]}の時点）: 問題 ${r.errors.length}件 / 警告 ${r.warnings.length}件。${c.relFromRoot(root, dest)} を作りました。`);
  if (r.errors.length) console.log(`問題（直すまで承認できません）:\n- ${r.errors.join("\n- ")}`);
  if (r.warnings.length) console.log(`警告（人が判断します）:\n- ${r.warnings.join("\n- ")}`);
  if (r.errors.length) process.exitCode = 1;
}

// 人が「差し戻し」を選んだ直後（history の最後が reject）だけ、戻り先の工程を指定できる。
function cmdRewind(root, args) {
  const state = c.loadState(root);
  const f = currentFeature(root, state);
  const target = args[0] === "design" ? "ui" : args[0]; // design は改名前の名前
  const ri = args.indexOf("--reason");
  const reason = ri >= 0 ? (args[ri + 1] || "").trim() : "";
  if (!["ui", "requirements", "spec", "plan", "tasks", "implement"].includes(target)) fail("戻り先は ui・requirements・spec・plan・tasks・implement のどれかを指定してください。");
  if (!reason) fail('理由が必要です: node state.js rewind <工程> --reason "なぜ戻るのか"');
  const last = f.history[f.history.length - 1];
  if (!last || last.decision !== "reject" || last.rewound) fail("rewind は、人が承認の質問で「差し戻し」を選んだ直後にだけ使えます（AI が勝手に戻すことはできません）。");
  if (target === "ui") {
    // UI設計の再オープン: 工程と他の承認は変えない。再承認までゲートが他の承認を止める。
    if (!f.ui) fail("この機能は UI設計の流れを使っていないため、戻り先にできません。");
    f.ui.status = "in_progress";
    f.ui.approved_at = null;
    delete f.rewind_pending;
    last.rewound = { to: "ui", reason };
    c.saveState(root, state);
    const doc = c.featureFile(root, state.current, "ui.md");
    console.log(`[ai-dev] ${state.current} の UI設計を再オープンしました（理由: ${reason}）。${doc} とモックを直し、再び承認されるまで、ほかの承認は求められません。理由を ${doc} の決定ログに書き、直したあと指摘を直す修正タスクを足してください（add-fix）。`);
    return;
  }
  const i = c.PHASES.indexOf(target);
  if (i > c.PHASES.indexOf(f.phase)) fail(`${c.PHASE_LABELS[target]} は今の工程（${c.PHASE_LABELS[f.phase]}）より先です。`);
  f.approved = f.approved.filter((p) => c.PHASES.indexOf(p) < i);
  if (i < c.PHASES.indexOf("implement")) delete f.tdd;
  f.phase = target;
  f.status = "in_progress";
  flow.reopen(f, target);
  delete f.review_check;
  delete f.rewind_pending;
  last.rewound = { to: target, reason };
  c.saveState(root, state);
  console.log(`[ai-dev] ${state.current} を ${c.PHASE_LABELS[target]} の工程に戻しました（理由: ${reason}）。理由を戻った工程の決定ログに書いてください。`);
}

// amend: 承認済みの成果物への後からの補足を amendments.md に記録する（成果物そのものは変えない）。
function cmdAmend(root, args) {
  const state = c.loadState(root);
  currentFeature(root, state);
  const target = args[0];
  let note = "";
  let reason = "";
  for (let i = 1; i < args.length; i += 2) {
    if (args[i] === "--note") note = args[i + 1] || "";
    else if (args[i] === "--reason") reason = args[i + 1] || "";
    else fail(`知らないオプションです: ${args[i]}`);
  }
  if (!target || !note || !reason) fail('使い方: state.js amend <対象ID（例: 001-AC-10-01）> --note "補足" --reason "なぜ"');
  const file = amend.add(root, state.current, { target, note, reason });
  console.log(`[ai-dev] ${c.relFromRoot(root, file)} に補足を記録しました。承認済みの成果物は変えていません。承認の質問のときに、この差分を人に見せてください。`);
}

// 受け入れで人が確かめた結果を記録する。
function cmdVerify(root, args) {
  const state = c.loadState(root);
  const f = currentFeature(root, state);
  if (f.phase !== "acceptance" || f.status !== "in_progress") fail(`${state.current} の今の工程は ${c.PHASE_LABELS[f.phase]}（${c.statusLabel(f.status)}）です。受け入れの工程で使ってください。`);
  const usage = "使い方: state.js verify <ID> pass|fail [--reason 理由]";
  const [itemId, result, ...rest] = args;
  if (!itemId || !result) fail(usage);
  let reason = "";
  for (let i = 0; i < rest.length; i += 2) {
    // --note は改名前の名前（非推奨）
    if (rest[i] !== "--reason" && rest[i] !== "--note") fail(`知らないオプションです: ${rest[i]}`);
    reason = (rest[i + 1] || "").trim();
  }
  try {
    const a = review.recordVerify(root, state.current, f, itemId, result, reason);
    c.saveState(root, state);
    const left = review.acceptanceItems(root, state.current).filter((x) => !(f.acceptance_checks || {})[x.id]);
    console.log(`[ai-dev] ${itemId} を「${result === "pass" ? "合格" : "不合格"}」として記録しました。${c.relFromRoot(root, a.dest)} を更新しました。結果がまだの項目: ${left.length}件${left.length ? "（" + left.map((x) => x.id).join("・") + "）" : ""}`);
  } catch (e) {
    fail(e.message);
  }
}

// 人の承認がいらない工程を、機械の確認が通ったときだけ次へ進める。
// 要件定義は spec の承認でまとめて承認するので、ここでは凍結しない。
function cmdAdvance(root) {
  const state = c.loadState(root);
  const f = currentFeature(root, state);
  const id = state.current;
  const phase = f.phase;
  if (f.status !== "in_progress") fail("作業中の工程ではありません（state.js start）。");
  if (f.rewind_pending) fail("差し戻しの直後です。先に戻り先を人に聞いてください（[rewind:<番号>] の質問）。");
  if (!["requirements", "plan", "tasks", "implement", "review"].includes(phase)) fail(`${c.PHASE_LABELS[phase]} は、人の承認が必要です。`);
  if (c.uiPending(f)) fail("UI設計が未承認です。");
  const file = c.PHASE_FILES[phase];
  if (file) {
    const doc = path.join(root, "specs", id, file);
    const tpl = path.join(c.paths(root).templates, file);
    if (!fs.existsSync(doc)) fail(`成果物 specs/${id}/${file} がありません。`);
    if (fs.existsSync(tpl)) {
      const r = checkLock(render(fs.readFileSync(tpl, "utf8"), { NNN: c.featureNumber(id), feature: id }), fs.readFileSync(doc, "utf8"));
      if (!r.ok) fail(`${file}: ${r.reason}`);
    }
  }
  const t = trace.traceFeature(root, id, phase);
  if (t && t.errors.length) fail(`トレースに問題があります。\n- ${t.errors.join("\n- ")}`);
  const extra = flow.blocker(f, phase);
  if (extra) fail(extra);
  if (phase === "implement") {
    const left = tdd.remaining(f);
    if (!f.tdd || !Object.keys(f.tdd).length || left.length) fail(`終わっていないタスクがあります: ${left.join("・") || "記録なし"}`);
  }
  if (phase === "plan") {
    const why = verdict.planBlocker(root, id, f);
    if (why) fail(why);
  }
  if (phase === "review") {
    const why = review.approvalBlocker(root, id, f, "review");
    if (why) fail(why);
  }
  if (phase === "plan" || phase === "review") {
    const r = risk.assess(root, id, f, phase);
    if (r.level === "high") fail(`高リスクなので、人の承認が必要です。\n- ${r.reasons.join("\n- ")}`);
  }
  if (phase !== "requirements" && !f.approved.includes(phase)) f.approved.push(phase);
  f.history.push({ at: new Date().toISOString(), phase, decision: "auto" });
  f.phase = c.nextPhase(phase);
  f.status = "not_started";
  f.resume_note = null;
  if (t) trace.writeTraceMd(root, id, phase, t);
  c.saveState(root, state);
  console.log(`[ai-dev] ${id} の${c.PHASE_LABELS[phase]}は、人の承認なしで進めました。次の工程: ${c.PHASE_LABELS[f.phase]}。`);
}

// risk: 今の変更のリスク（高・低）と理由を表示する。high を指定すると、高リスクに上げる。
function cmdRisk(root, args) {
  const state = c.loadState(root);
  const f = currentFeature(root, state);
  if (args[0] === "high") {
    const reason = args[args.indexOf("--reason") + 1];
    if (args.indexOf("--reason") < 0 || !reason) fail('使い方: state.js risk high --reason "なぜ"');
    f.risk_forced = reason;
    c.saveState(root, state);
  } else if (args.length) fail("リスクは上げることだけできます: state.js risk [high --reason X]");
  const r = risk.assess(root, state.current, f, c.PHASES.indexOf(f.phase) <= c.PHASES.indexOf("plan") ? "plan" : "review");
  console.log(`[ai-dev] リスク: ${r.level === "high" ? "高" : "低"}${r.reasons.length ? "\n- " + r.reasons.join("\n- ") : ""}`);
}

// レビューで問題が見つかったら、人を待たずに実装へ戻って直す。3回まで。
function cmdFix(root) {
  const state = c.loadState(root);
  const f = currentFeature(root, state);
  if (f.phase !== "review" || f.status !== "in_progress") fail("fix はレビューの工程でだけ使えます。");
  const open = review.listFindings(root, state.current).filter((x) => x.severity === "blocker" && review.unresolved(x));
  const judged = path.join(root, "specs", state.current, c.featureFile(root, state.current, "review-verdict.md"));
  const rejected = fs.existsSync(judged) && /^判定[:：]\s*不合格/m.test(fs.readFileSync(judged, "utf8"));
  if (!open.length && !rejected && !(f.review_check && !f.review_check.ok)) fail("直す問題（未解決の blocker か機械チェックの不合格）がありません。");
  if ((f.fix_rounds || 0) >= 3) fail("3回直しても合格しません。止まって、人に聞いてください（承認の質問で「差し戻し」か「一時中断」を選んでもらう）。");
  f.fix_rounds = (f.fix_rounds || 0) + 1;
  f.approved = f.approved.filter((p) => p !== "implement");
  flow.reopen(f, "implement");
  f.history.push({ at: new Date().toISOString(), phase: "review", decision: "fix" });
  f.phase = "implement";
  delete f.review_check;
  c.saveState(root, state);
  console.log(`[ai-dev] 実装に戻りました（${f.fix_rounds}/3回目）。指摘ごとに tdd.js add-fix --title "…" --ac <AC> --prevent "<同じ失敗を防ぐ仕組み>" で修正タスクを足してください。`);
}

// PR の説明を作る。push は人、そのあと AI が gh pr create、マージは人。
function cmdPr(root) {
  const state = c.loadState(root);
  const f = currentFeature(root, state);
  const id = state.current;
  if (f.status !== "done") fail("PR は、受け入れが承認されたあとに作ります。");
  const read = (file) => {
    const p = path.join(root, "specs", id, file);
    return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : "";
  };
  const r = risk.assess(root, id, f, "review");
  const d = risk.diffSinceMain(root);
  const uiDoc = read(c.featureFile(root, id, "ui.md"));
  const dsg = [...new Set(uiDoc.match(new RegExp(`${c.featureNumber(id)}-DSG-\\d+`, "g")) || [])];
  const focus = r.level === "high" ? r.reasons.slice(0, 3) : [];
  const body = [
    `## 何のためか`, trace.editBlock(read("request.md"), "want").trim() || "（要望書を参照）", "",
    `仕様: specs/${id}/requirements.md・specs/${id}/spec.md`, "",
    "## 変えた画面と項目",
    ...(dsg.length ? [`画面の部品（${c.featureFile(root, id, "ui.md")}）: ${dsg.join("・")}`] : ["画面の部品: なし（UI設計を使っていない）"]),
    "変えたファイル:",
    ...(d && d.files.length ? d.files.map((x) => `- ${x}`) : ["- （調べられませんでした）"]), "",
    "## 画面の写真", "<!-- 人が貼る（画面がない変更なら「なし」と書く） -->", "",
    `## リスク: ${r.level === "high" ? "高" : "低"}`, ...r.reasons.map((x) => `- ${x}`), "",
    "## 人に見てほしいところ（3つまで）",
    ...(focus.length ? focus.map((x) => `- ${x}`) : ["<!-- 進行役が、人に見てほしいところを3つまで書く -->"]), "",
    "## テストと確認の結果", read("acceptance.md") || "（acceptance.md なし）", "",
    "## 元に戻す方法", "このPRを取り消すコミットを足す（revert）。", "",
    "## 使った AI", "Claude Code（ai-dev プラグイン）。工程ごとのモデルは .ai-dev/config.json の profiles のとおり。",
  ].join("\n");
  const dest = path.join(root, "specs", id, "pr.md");
  fs.writeFileSync(dest, body + "\n");
  console.log(`[ai-dev] PR の説明を specs/${id}/pr.md に作りました。「画面の写真」と「人に見てほしいところ」の欄を埋めてからコミットして、人に push してもらってから:\ngh pr create --title "${id}" --body-file specs/${id}/pr.md`);
}

// request-check: 要望書に、空の欄やあいまいな言葉・未決の言葉が残っていないかを確かめる。
function cmdRequestCheck(root) {
  const state = c.loadState(root);
  currentFeature(root, state);
  const doc = path.join(root, "specs", state.current, c.PHASE_FILES.request);
  if (!fs.existsSync(doc)) fail(`specs/${state.current}/request.md がありません。`);
  const r = checkRequestDoc(root, fs.readFileSync(doc, "utf8"));
  if (!r.ok) fail(`要望書に、先へ進む前に人に確かめることが ${r.errors.length}件あります。\n- ${r.errors.join("\n- ")}`);
  console.log("[ai-dev] 要望書: 機械の確認は問題なし（具体的か・各項目に理由があるかは、事前確認で人に確かめてください）。");
}

// questions: 質問集のうち、まだ人に聞いていないものを表示する。工程を省くと、今の工程（UI設計が作業中なら ui）のものを見る。
function cmdQuestions(root, kindArg) {
  const state = c.loadState(root);
  const f = currentFeature(root, state);
  const kind = kindArg || (f.ui && f.ui.status === "in_progress" ? "ui" : f.phase);
  if (!questions.KINDS[kind]) fail(kindArg ? "使い方: state.js questions [request|ui|plan]" : `${c.PHASE_LABELS[kind]} の工程には、質問集の質問はありません。`);
  const file = kind === "ui" ? c.featureFile(root, state.current, "ui.md") : c.PHASE_FILES[kind];
  const doc = path.join(root, "specs", state.current, file);
  if (!fs.existsSync(doc)) fail(`specs/${state.current}/${file} がありません。`);
  const guide = questions.readGuide(root, kind);
  console.log(`[ai-dev] 質問集: ${guide.file}`);
  if (guide.errors.length) fail(guide.errors.join("\n- "));
  const text = fs.readFileSync(doc, "utf8");
  if (!questions.readRecord(text)) return console.log(`[ai-dev] ${file} には「質問の記録」の欄がありません（この仕組みより前に作った成果物）。機械の確認はしません。`);
  const r = questions.check(guide.text, text, kind);
  if (!r.open.length && !r.errors.length) return console.log(`[ai-dev] ${questions.KINDS[kind]}: 人に聞いていない質問はありません。`);
  fail(`${questions.KINDS[kind]}: 人に聞いていない質問が ${r.open.length}件あります。${[...r.errors, ...r.open.map((q) => `${q.id} ${q.ask}`)].map((x) => `\n- ${x}`).join("")}`);
}

// show: 機能ごとの工程・状態・承認を表示し、作業中の機能の成果物（LOCK・コミット漏れ・要望書）を確かめる。
function cmdShow(root) {
  const state = c.loadState(root);
  const ids = Object.keys(state.features).sort();
  if (asks.livePanel(root)) console.log("[ai-dev] 人が管理画面を開いています。承認は state.js ask でお願いしてください。");
  for (const r of (state.ask_results || []).filter((x) => !x.read)) console.log(`[ai-dev] 画面での答え（まだ受け取っていません。state.js ask ${r.kind}${r.target ? " " + r.target : ""} で受け取れます）: ${r.key}`);
  if (ids.length === 0) return console.log(`[ai-dev] まだ機能はありません。${features.read(root) ? "機能台帳があります（state.js features で確かめられます）。" : ""}`);
  for (const id of ids) {
    const f = state.features[id];
    const mark = id === state.current ? "▶" : " ";
    console.log(`${mark} ${id}: ${c.PHASE_LABELS[f.phase]}（${c.statusLabel(f.status)}） 承認済み: ${f.approved.map((p) => c.PHASE_LABELS[p]).join("・") || "なし"}`);
    if (f.ui) console.log(`    ui: ${c.UI_LABELS[f.ui.status] || f.ui.status}`);
  }
  const f = state.current && state.features[state.current];
  if (!f) return;
  // 実際のファイルと合っているかを確かめる（4-3）。
  const problems = [];
  const checkFiles = [...f.approved, f.phase].map((p) => ({ phase: p, file: c.PHASE_FILES[p] }));
  if (f.ui) checkFiles.push({ phase: "ui", file: c.featureFile(root, state.current, "ui.md"), ui: true });
  for (const { phase, file, ui } of checkFiles) {
    if (!file) continue;
    const doc = path.join(root, "specs", state.current, file);
    if (!fs.existsSync(doc)) {
      if (ui || f.approved.includes(phase) || f.status === "in_progress") problems.push(`${file} がありません`);
      continue;
    }
    const tpl = path.join(c.paths(root).templates, file);
    if (!fs.existsSync(tpl)) continue;
    const r = checkLock(render(fs.readFileSync(tpl, "utf8"), { NNN: state.current.slice(0, 3), feature: state.current }), fs.readFileSync(doc, "utf8"));
    if (!r.ok) problems.push(`${file}: ${r.reason}`);
  }
  const reqDoc = path.join(root, "specs", state.current, c.PHASE_FILES.request);
  if (f.phase === "request" && fs.existsSync(reqDoc)) problems.push(...checkRequestDoc(root, fs.readFileSync(reqDoc, "utf8")).errors.map((e) => `request.md: ${e}`));
  const g = spawnSync("git", ["status", "--porcelain", "--", `specs/${state.current}`], { cwd: root, encoding: "utf8" });
  if (g.status === 0 && g.stdout.trim()) problems.push(`コミットしていない変更があります:\n${g.stdout.trimEnd()}`);
  if (f.tdd && Object.keys(f.tdd).length) {
    console.log(`TDD の進み具合: ${Object.keys(f.tdd).sort().map((t) => `${t}=${tdd.STEP_LABELS[f.tdd[t].step].split("（")[0]}`).join(" / ")}`);
  }
  const extra = flow.pending(f, f.phase);
  if (extra.length) console.log(`人がフローに足したステップ（この工程で終えるもの）: ${extra.map((x) => `${x.id}「${x.title}」（${x.who}）`).join(" / ")}`);
  const nAmend = amend.count(root, state.current);
  if (nAmend) console.log(`凍結後の補足: ${nAmend}件（specs/${state.current}/amendments.md）`);
  if (f.resume_note) console.log(`中断メモ: やったこと=${f.resume_note.done || "-"} / 次=${f.resume_note.next || "-"}${f.resume_note.open_questions.length ? " / 未解決=" + f.resume_note.open_questions.join("; ") : ""}`);
  console.log(problems.length ? `確認が必要なこと:\n- ${problems.join("\n- ")}` : "ファイルの状態: 問題なし");
}

// step: 人がフローに足した、AI の作業のステップを、終わったものとして記録する。
function cmdStep(root, args) {
  const state = c.loadState(root);
  const f = currentFeature(root, state);
  const s = flow.extras(f).find((x) => x.id === args[0]);
  if (!s) fail(`足したステップ ${args[0] || "（ID なし）"} はありません。今の機能にあるもの: ${flow.extras(f).map((x) => `${x.id}「${x.title}」`).join("・") || "なし"}`);
  if (s.who === "人") fail(`ステップ「${s.title}」は人が行います。AI は終わったことにできません（state.js ask step ${s.id} でお願いしてください）。`);
  const ni = args.indexOf("--note");
  flow.finish(f, s.id, "AI", ni >= 0 ? args[ni + 1] : "");
  f.history.push({ at: new Date().toISOString(), phase: f.phase, decision: "step", step: s.title });
  c.saveState(root, state);
  console.log(`[ai-dev] ステップ「${s.title}」を、終わったものとして記録しました。`);
}

const ASK_WAIT_SEC = 540;

// ask: 人が開いている管理画面に、承認をお願いして、答えを待つ。答えが来たら、フックと同じ文を表示する。
function cmdAsk(root, args) {
  const usage = "使い方: state.js ask <工程|ui|features|rewind|retry <タスクID>|step <ID>> [--note 一言] [--wait 秒]";
  const kind = args[0] === "design" ? "ui" : args[0];
  if (!kind || !["features", "rewind", "retry", "step", "ui", ...c.PHASES].includes(kind)) fail(usage);
  const withTarget = kind === "retry" || kind === "step";
  const target = withTarget ? args[1] : null;
  if (withTarget && (!target || target.startsWith("--"))) fail(usage);
  let wait = ASK_WAIT_SEC;
  let note = "";
  const points = {};
  for (let i = withTarget ? 2 : 1; i < args.length; i += 2) {
    const name = args[i].replace(/^--/, "");
    const v = (args[i + 1] || "").trim();
    if (args[i] === "--note") note = v;
    else if (args[i] === "--wait") wait = Number(v);
    else if (args[i].startsWith("--") && asks.POINTS[name]) points[name] = v;
    else fail(`知らないオプションです: ${args[i]}`);
  }
  if (!Number.isFinite(wait) || wait < 0) fail("--wait は秒の数で指定してください。");
  const update = (fn) => {
    const release = c.lockState(root);
    try {
      const state = c.loadState(root);
      const r = fn(state);
      c.saveState(root, state);
      return r;
    } finally {
      release();
    }
  };
  const show = (r) => console.log(r.message);
  let ask;
  try {
    const first = update((state) => {
      if (kind !== "features") currentFeature(root, state);
      const key = kind === "features" ? asks.LIST_KEY : state.current;
      // 前に待っていた間に答えが来ていたら、もう一度は聞かない。
      const done = asks.takeResult(state, (x) => x.key === key && x.kind === kind && x.target === target);
      if (done) return { done };
      if (!asks.livePanel(root)) throw new Error("管理画面が開いていません。承認は AskUserQuestion の質問で聞いてください。");
      return { key, ask: asks.request(root, state, { key, kind, target, note, points }) };
    });
    if (first.done) return show(first.done);
    ask = first;
  } catch (err) {
    fail(err.message);
  }
  const until = Date.now() + wait * 1000;
  for (;;) {
    const state = c.loadState(root);
    if ((state.ask_results || []).some((x) => x.n === ask.ask.n)) return show(update((s) => asks.takeResult(s, (x) => x.n === ask.ask.n) || { message: "[ai-dev] この答えは、もう受け取っています。" }));
    const cur = (state.asks || {})[ask.key];
    if (!cur || cur.n !== ask.ask.n) fail("このお願いは、新しいお願いに置きかわりました。");
    if (!asks.livePanel(root)) {
      update((s) => void (s.asks && s.asks[ask.key] && s.asks[ask.key].n === ask.ask.n && delete s.asks[ask.key]));
      fail("管理画面が閉じられました。まだ答えは出ていません。承認は AskUserQuestion の質問で聞いてください。");
    }
    if (Date.now() >= until) {
      console.log("[ai-dev] まだ答えが出ていません（お願いは画面に残っています）。同じ命令をもう一度実行して、続けて待ってください。答えが出るまで、先へ進まないでください。");
      process.exitCode = 3;
      return;
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 700);
  }
}

const [cmd, ...args] = process.argv.slice(2);
const root = requireRoot();
// 状態を変える命令は、並べて進めているタスクの記録と書きこみが重ならないようにする（終わると自動で放す）。
if (["features", "new", "start", "note", "switch", "ui", "verify", "rewind", "amend", "advance", "risk", "fix", "pr", "step"].includes(cmd)) {
  try {
    c.lockState(root);
  } catch (err) {
    fail(err.message);
  }
}
if (cmd === "show") cmdShow(root);
else if (cmd === "features") cmdFeatures(root, args[0]);
else if (cmd === "new") {
  const fi = args.indexOf("--fix-of");
  cmdNew(root, args[0], fi >= 0 ? args[fi + 1] : null);
}
else if (cmd === "start") cmdStart(root);
else if (cmd === "note") cmdNote(root, args);
else if (cmd === "switch") cmdSwitch(root, args[0]);
else if (cmd === "trace") cmdTrace(root);
else if (cmd === "request-check") cmdRequestCheck(root);
else if (cmd === "questions") cmdQuestions(root, args[0]);
else if (cmd === "ui") cmdUi(root, args);
else if (cmd === "design") fail("state.js design は state.js ui に改名しました: node state.js ui start");
else if (cmd === "verify") cmdVerify(root, args);
else if (cmd === "rewind") cmdRewind(root, args);
else if (cmd === "amend") cmdAmend(root, args);
else if (cmd === "advance") cmdAdvance(root);
else if (cmd === "risk") cmdRisk(root, args);
else if (cmd === "fix") cmdFix(root);
else if (cmd === "pr") cmdPr(root);
else if (cmd === "ask") cmdAsk(root, args);
else if (cmd === "step") cmdStep(root, args);
else fail("使い方: state.js ask <工程> | step <ID> | advance | risk | fix | pr | show | request-check | questions [request|ui|plan] | features [start] | new <slug> | start | ui start | verify <ID> pass|fail [--reason 理由] | note --done X --next Y [--open Q] | switch <機能ID> | trace | rewind <工程|ui> --reason X | amend <ID> --note X --reason Y");
