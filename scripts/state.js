#!/usr/bin/env node
// /dev が状態を更新するための専用スクリプト。承認を書く命令はない（承認はフックだけが記録する）。
//
//   node state.js show                 今の状態と、成果物のチェック結果を表示する
//   node state.js new <slug>           機能を作る（番号を振り、機能ブランチを作り、要望書のテンプレートをコピーする）
//   node state.js start                今の工程を始める（テンプレートをコピーして「作業中」にする）
//   node state.js note --done X --next Y [--open Q]...   中断メモを残す
//   node state.js switch <機能ID>      作業する機能を切り替える
//   node state.js trace                今の工程の時点でトレースを確かめ、specs/<機能ID>/trace.md を作る（問題があれば終了コード 1）
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const c = require("./lib/common");
const { render, checkLock } = require("./lib/lock");
const trace = require("./lib/trace");
const tdd = require("./lib/tdd");
const review = require("./lib/review");

function fail(msg) {
  console.error(`[ai-dev] ${msg}`);
  process.exit(1);
}

function requireRoot() {
  const root = c.findProjectRoot(process.cwd());
  if (!root || !fs.existsSync(c.paths(root).config)) fail("このプロジェクトはまだ準備していません（.ai-dev/config.json がありません）。");
  return root;
}

function currentFeature(root, state) {
  const f = state.current && state.features[state.current];
  if (!f) fail("作業中の機能がありません。state.js new <slug> で作ってください。");
  return f;
}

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

function cmdNew(root, slug) {
  if (!slug || !/^[a-z0-9][a-z0-9-]*$/.test(slug)) fail("slug は英小文字・数字・ハイフンで指定してください（例: login）。");
  const state = c.loadState(root);
  const used = new Set(Object.keys(state.features).map(c.featureNumber));
  const specs = c.paths(root).specs;
  if (fs.existsSync(specs)) for (const d of fs.readdirSync(specs)) if (/^\d{3}-/.test(d)) used.add(d.slice(0, 3));
  // ID は再利用しないので、使われた番号の最大値の次にする。
  const max = Math.max(0, ...[...used].map(Number));
  const id = `${String(max + 1).padStart(3, "0")}-${slug}`;
  state.features[id] = { phase: "request", status: "in_progress", approved: [], resume_note: null, history: [] };
  state.current = id;
  const dest = copyTemplate(root, id, "request");
  c.saveState(root, state);

  const config = c.loadConfig(root);
  const rule = (config.branch_rules && config.branch_rules.feature) || "feature/{NNN}-{slug}";
  const branch = rule.replace("{NNN}", id.slice(0, 3)).replace("{slug}", slug);
  const g = spawnSync("git", ["switch", "-c", branch], { cwd: root, encoding: "utf8" });
  const branchMsg = g.status === 0 ? `機能ブランチ ${branch} を作りました。` : `機能ブランチ ${branch} を作れませんでした: ${(g.stderr || "").trim()}`;
  console.log(`[ai-dev] 機能 ${id} を作りました。要望書: ${c.relFromRoot(root, dest)}\n[ai-dev] ${branchMsg}`);
}

function cmdStart(root) {
  const state = c.loadState(root);
  const f = currentFeature(root, state);
  if (!c.IMPLEMENTED.includes(f.phase)) fail(`${c.PHASE_LABELS[f.phase]} の工程は、この版の ai-dev ではまだ作られていません。`);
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
    const a = review.writeAcceptance(root, state.current, f);
    extra = `自動テストで確かめる AC ${a.auto.length}件・人が確認する AC ${a.manual.length}件。${c.relFromRoot(root, a.dest)} を作りました。`;
  }
  c.saveState(root, state);
  console.log(`[ai-dev] ${state.current} の${c.PHASE_LABELS[f.phase]}を始めました。${dest ? "成果物: " + c.relFromRoot(root, dest) : ""}${extra}`);
}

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

function cmdSwitch(root, id) {
  const state = c.loadState(root);
  if (!state.features[id]) fail(`${id} はありません。`);
  state.current = id;
  c.saveState(root, state);
  console.log(`[ai-dev] 作業する機能を ${id} にしました。`);
}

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

function cmdShow(root) {
  const state = c.loadState(root);
  const ids = Object.keys(state.features).sort();
  if (ids.length === 0) return console.log("[ai-dev] まだ機能はありません。");
  for (const id of ids) {
    const f = state.features[id];
    const mark = id === state.current ? "▶" : " ";
    console.log(`${mark} ${id}: ${c.PHASE_LABELS[f.phase]}（${c.statusLabel(f.status)}） 承認済み: ${f.approved.map((p) => c.PHASE_LABELS[p]).join("・") || "なし"}`);
  }
  const f = state.current && state.features[state.current];
  if (!f) return;
  // 実際のファイルと合っているかを確かめる（4-3）。
  const problems = [];
  for (const phase of [...f.approved, f.phase]) {
    const file = c.PHASE_FILES[phase];
    if (!file) continue;
    const doc = path.join(root, "specs", state.current, file);
    if (!fs.existsSync(doc)) {
      if (f.approved.includes(phase) || f.status === "in_progress") problems.push(`${file} がありません`);
      continue;
    }
    const tpl = path.join(c.paths(root).templates, file);
    if (!fs.existsSync(tpl)) continue;
    const r = checkLock(render(fs.readFileSync(tpl, "utf8"), { NNN: state.current.slice(0, 3), feature: state.current }), fs.readFileSync(doc, "utf8"));
    if (!r.ok) problems.push(`${file}: ${r.reason}`);
  }
  const g = spawnSync("git", ["status", "--porcelain", "--", `specs/${state.current}`], { cwd: root, encoding: "utf8" });
  if (g.status === 0 && g.stdout.trim()) problems.push(`コミットしていない変更があります:\n${g.stdout.trimEnd()}`);
  if (f.tdd && Object.keys(f.tdd).length) {
    console.log(`TDD の進み具合: ${Object.keys(f.tdd).sort().map((t) => `${t}=${tdd.STEP_LABELS[f.tdd[t].step].split("（")[0]}`).join(" / ")}`);
  }
  if (f.resume_note) console.log(`中断メモ: やったこと=${f.resume_note.done || "-"} / 次=${f.resume_note.next || "-"}${f.resume_note.open_questions.length ? " / 未解決=" + f.resume_note.open_questions.join("; ") : ""}`);
  console.log(problems.length ? `確認が必要なこと:\n- ${problems.join("\n- ")}` : "ファイルの状態: 問題なし");
}

const [cmd, ...args] = process.argv.slice(2);
const root = requireRoot();
if (cmd === "show") cmdShow(root);
else if (cmd === "new") cmdNew(root, args[0]);
else if (cmd === "start") cmdStart(root);
else if (cmd === "note") cmdNote(root, args);
else if (cmd === "switch") cmdSwitch(root, args[0]);
else if (cmd === "trace") cmdTrace(root);
else fail("使い方: state.js show | new <slug> | start | note --done X --next Y [--open Q] | switch <機能ID> | trace");
