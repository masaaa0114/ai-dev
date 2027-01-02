// レビューと受け入れの機械チェック。
// テスト・lint・カバレッジはコマンドを実際に動かして判定し、結果は state.json の review_check に記録する。
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const c = require("./common");
const trace = require("./trace");
const tdd = require("./tdd");
const verdict = require("./verdict");

const AUTO = "自動テスト";
const MANUAL = "人が確認";

// specs/<機能ID>/ の成果物を読む。ないときは null。
function readDoc(root, featureId, file) {
  const p = path.join(root, "specs", featureId, file);
  return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null;
}

// 表の見出しから、列の番号を返す。ないときは -1。
function col(headers, name) {
  return headers.indexOf(name);
}

// 改名前のテンプレートから作った表は、古い列名のままなので、両方を受け付ける。
function colAny(headers, ...names) {
  return names.map((n) => col(headers, n)).find((i) => i >= 0) ?? -1;
}

// requirements.md の AC の表と、review.md の「人が確認する項目への切り替え」から、AC の一覧を作る。
function listAcs(root, featureId) {
  const req = readDoc(root, featureId, "requirements.md");
  if (!req) return [];
  const { headers, rows } = trace.parseTable(trace.editBlock(req, "acceptance"));
  const [iId, iKind, iGiven, iWhen, iThen, iMethod] = ["ID", "種別", "Given", "When", "Then", "確認方法"].map((n) => col(headers, n));
  const iReq = colAny(headers, "対象REQ", "対応FR");
  const review = readDoc(root, featureId, "review.md");
  const overrides = new Map();
  if (review) for (const r of trace.parseTable(trace.editBlock(review, "manual")).rows) if (/^\d{3}-AC-/.test(r[0] || "")) overrides.set(r[0], r[1] || "");
  const out = [];
  for (const r of rows) {
    const id = r[0];
    if (!/^\d{3}-AC-\d+-\d+$/.test(id || "")) continue;
    const method = (iMethod >= 0 ? r[iMethod] || "" : "").trim();
    const manualByReq = method === MANUAL;
    out.push({
      id,
      req: iReq >= 0 ? r[iReq] || "" : "",
      kind: iKind >= 0 ? r[iKind] || "" : "",
      text: [iGiven, iWhen, iThen].map((i) => (i >= 0 ? r[i] || "" : "")).join(" / "),
      manual: manualByReq || overrides.has(id),
      reason: overrides.has(id) ? overrides.get(id) : manualByReq ? "要件定義で「人が確認」と決めた" : "",
    });
  }
  return out;
}

// ui.md の「画面確認の項目」（VC）の一覧。ui.md がなければ空。
function listVisualChecks(root, featureId) {
  const doc = readDoc(root, featureId, c.featureFile(root, featureId, "ui.md"));
  if (!doc) return [];
  const { headers, rows } = trace.parseTable(trace.editBlock(doc, "visual-checks"));
  const [iId, iTarget, iWidth, iThen, iMethod] = ["ID", "対象DSG・UX", "画面幅", "確認すること（Then）", "確認方法"].map((n) => col(headers, n));
  const get = (r, i) => (i >= 0 ? r[i] || "" : "");
  return rows
    .filter((r) => /^\d{3}-VC-\d+$/.test(r[iId >= 0 ? iId : 0] || ""))
    .map((r) => ({ id: r[iId >= 0 ? iId : 0], target: get(r, iTarget), width: get(r, iWidth), then: get(r, iThen), method: get(r, iMethod) }));
}

// review.md の指摘の一覧。
function listFindings(root, featureId) {
  const review = readDoc(root, featureId, "review.md");
  if (!review) return [];
  const { headers, rows } = trace.parseTable(trace.editBlock(review, "findings"));
  const [iId, iSev, iText, iPlace, iCause, iState] = ["ID", "重大度", "指摘", "場所", "原因", "状態"].map((n) => col(headers, n));
  const iRef = colAny(headers, "対象AC・SPEC", "関係AC/SPEC");
  return rows
    .filter((r) => (r[iId] || "").trim())
    .map((r) => ({
      id: r[iId],
      severity: (iSev >= 0 ? r[iSev] || "" : "").toLowerCase(),
      text: iText >= 0 ? r[iText] || "" : "",
      place: iPlace >= 0 ? r[iPlace] || "" : "",
      ref: iRef >= 0 ? r[iRef] || "" : "",
      cause: iCause >= 0 ? r[iCause] || "" : "",
      state: iState >= 0 ? r[iState] || "" : "",
    }));
}

// 指摘がまだ解決していないか（状態が「解決済み」「却下」でない）。
function unresolved(f) {
  return !/^(解決済み|却下)/.test(f.state.trim());
}

// git を実行する。
function git(root, ...args) {
  return spawnSync("git", args, { cwd: root, encoding: "utf8" });
}

// 今のコミット（HEAD）の SHA を返す。取れなければ null。
function headSha(root) {
  const r = git(root, "rev-parse", "HEAD");
  return r.status === 0 ? r.stdout.trim() : null;
}

// 成果物（specs/）以外に、コミットしていない変更があるか。
function dirtyFiles(root) {
  const r = git(root, "status", "--porcelain", "--", ".", ":(exclude)specs", ":(exclude).ai-dev");
  return r.status === 0 ? r.stdout.split(/\r?\n/).filter(Boolean) : [];
}

// カバレッジの計測が、テスト全体の確認を兼ねるか。項目がない（この項目ができる前に準備した）プロジェクトでは、
// test_command に --cov の指定だけを足した pytest の命令のときに、兼ねるとみなす。false にしてあるときは、人の決めたとおりにする。
function coversTests(config) {
  if (config.coverage_runs_tests !== undefined) return config.coverage_runs_tests === true;
  const words = (s) => String(s || "").trim().split(/\s+/);
  const base = words(config.test_command);
  const cov = words(config.coverage_command);
  if (!/^((python3?|py) -m pytest|pytest)( |$)/.test(base.join(" "))) return false;
  return base.every((w, i) => cov[i] === w) && cov.length > base.length && cov.slice(base.length).every((w) => /^--cov(-(report|fail-under|branch|config))?(=[^\s;&|<>]+)?$/.test(w));
}

// カバレッジのコマンドの出力から、全体のカバレッジ（%）を読み取る。読めなければ null。
function parseCoverage(text) {
  // c8・jest は「All files」、Node 標準（--experimental-test-coverage）は「all files」と出す。
  const pipe = text.match(/All files\s*\|\s*(\d+(?:\.\d+)?)/i);
  if (pipe) return parseFloat(pipe[1]);
  const lines = text.split(/\r?\n/).filter((l) => /TOTAL|Statements|Lines|Total/i.test(l)).reverse();
  for (const l of lines) {
    const m = [...l.matchAll(/(\d+(?:\.\d+)?)\s*%/g)];
    if (m.length) return parseFloat(m[m.length - 1][1]);
  }
  return null;
}

// テストのコマンドの出力から、テストの数を読み取る（node --test・pytest・jest・vitest）。読めなければ null。
function parseTestCount(text) {
  const t = String(text || "").replace(/\x1b\[[0-9;]*m/g, "");
  const num = (re) => {
    const all = [...t.matchAll(re)];
    return all.length ? Number(all[all.length - 1][1]) : null;
  };
  const total = num(/^(?:#|ℹ) tests (\d+)/gm) ?? num(/^\s*Tests:?\s.*?(\d+) total/gm);
  if (total !== null) return { total, failed: num(/^(?:#|ℹ) fail (\d+)/gm) ?? num(/^\s*Tests:?\s.*?(\d+) failed/gm) ?? 0 };
  const line = t.split(/\r?\n/).reverse().find((l) => /\b\d+ (passed|failed)\b/.test(l));
  if (!line) return null;
  const n = (w) => Number((line.match(new RegExp(String.raw`(\d+) ${w}`)) || [])[1] || 0);
  return { total: n("passed") + n("failed"), failed: n("failed") };
}

// 機械チェック。errors があるとレビューを承認できない。
function runChecks(root, featureId, f, config) {
  const errors = [];
  const warnings = [];
  const info = [];
  let tests = null;
  let coverage = null;

  const dirty = dirtyFiles(root);
  const loose = dirty.some((l) => l.startsWith("??"));
  if (dirty.length) errors.push(`コミットしていない変更があります（成果物以外）:\n  ${dirty.join("\n  ")}${loose ? "\n  （?? は git に入っていないファイルです。アプリに要るものか、人に確かめてください。要らないものは、人が別の場所に移すか、.git/info/exclude に名前を足します。AI が消したり、確かめずにコミットしたりしないでください）" : ""}`);

  // 1. TDD の記録: すべてのタスクが red → green → refactor を終えている。
  const entries = Object.entries(f.tdd || {});
  if (entries.length === 0) errors.push("TDD の記録がありません。");
  for (const [id, e] of entries) {
    // red を免除した（red-waived。理由は記録済み）タスクも、red を終えたものとして数える。
    const events = (e.history || []).map((h) => (h.event === "red-waived" ? "red" : h.event)).filter((x) => ["red", "green", "refactor"].includes(x));
    const ok = e.step === "done" && events.includes("red") && events.indexOf("red") < events.lastIndexOf("green") && events.includes("refactor");
    if (!ok) errors.push(`${id} が red → green → refactor を終えていません（今: ${tdd.STEP_LABELS[e.step]}）`);
  }

  // 2. テスト全体。coverage_runs_tests が true なら、カバレッジの計測（テスト全体を動かす）が通ったときに兼ねる。
  // 計測が失敗したときは、テストの失敗かカバレッジの不足かを分けるため、test_command も動かす。
  const cov = config.coverage_command ? tdd.runCommand(root, config.coverage_command) : null;
  const shared = !!cov && coversTests(config) && !cov.broken && cov.code === 0;
  if (!config.test_command) errors.push("config.json の test_command が空です。");
  else if (shared) {
    tests = parseTestCount(cov.out);
    info.push("テスト全体: 通る（カバレッジの計測と兼ねる）");
  }
  else {
    const r = tdd.runCommand(root, config.test_command);
    tests = parseTestCount(r.out);
    if (r.broken) errors.push(`テストのコマンドを実行できませんでした: ${r.error || r.tail}`);
    else if (r.code !== 0) errors.push(`テスト全体が通りません（終了コード ${r.code}）:\n${r.tail}`);
    else info.push("テスト全体: 通る");
  }

  // 3. lint。
  if (config.lint_command) {
    const r = tdd.runCommand(root, config.lint_command);
    if (r.broken || r.code !== 0) errors.push(`lint が通りません:\n${r.tail}`);
    else info.push("lint: 通る");
  } else warnings.push("lint_command が未設定のため、lint は確かめていません。");

  // 4. カバレッジ。
  const min = Number(config.coverage_min);
  if (cov) {
    const r = cov;
    const pct = r.broken ? null : parseCoverage(r.out || r.tail);
    coverage = pct;
    if (r.broken || r.code !== 0) errors.push(`カバレッジの計測コマンドが失敗しました:\n${r.tail}`);
    else if (pct === null) warnings.push("カバレッジの数値を出力から読み取れませんでした。");
    else if (Number.isFinite(min) && pct < min) errors.push(`カバレッジが足りません: ${pct}% （基準 ${min}%）`);
    else info.push(`カバレッジ: ${pct}% （基準 ${min}%）`);
  } else warnings.push("coverage_command が未設定のため、カバレッジは未計測です。");

  // 5. AC とテストの対応。
  const acs = acsWithTests(root, featureId, f);
  for (const ac of acs) if (!ac.manual && ac.tests.length === 0) errors.push(`${ac.id} を確かめるテストがありません（テスト名か本文に AC の ID が入っているテスト）`);

  // 6. 指摘。
  const findings = listFindings(root, featureId);
  const open = findings.filter((x) => x.severity === "blocker" && unresolved(x));
  for (const x of open) errors.push(`未解決の blocker: ${x.id} ${x.text}`);
  const others = findings.filter((x) => x.severity !== "blocker" && unresolved(x));
  if (others.length) warnings.push(`未解決の指摘（blocker 以外）: ${others.map((x) => x.id).join("・")}`);

  // 7. TDD の例外（back・reset-base・免除）。テストを弱めていないかを、レビューで確かめる。
  const exceptions = tdd.exceptions(f);
  if (exceptions.length) warnings.push(`TDD の例外を使ったタスクがあります（${[...new Set(exceptions.map((x) => x.task))].join("・")}）。テストが弱められていないかを確かめてください（下の「TDD の例外の記録」）。`);

  return { errors, warnings, info, acs, findings, exceptions, tests, coverage };
}

// AC ごとに、ID が入っているテストのファイル。tasks.md の「テストのファイル」に書いた、決まりと違う置き場所のテストも数える。
function acsWithTests(root, featureId, f) {
  const snap = tdd.snapshot(root, tdd.extraTests(root, featureId, f));
  const testText = Object.keys(snap.tests).map((p) => ({ p, t: fs.readFileSync(path.join(root, p), "utf8") }));
  return listAcs(root, featureId).map((ac) => ({ ...ac, tests: testText.filter((x) => c.mentionsId(x.t, ac.id)).map((x) => x.p) }));
}

// 機械チェックの結果から review-checks.md の中身を作る。
function renderChecksMd(featureId, sha, r) {
  const list = (xs) => (xs.length ? xs.map((x) => `- ${x}`).join("\n") : "なし");
  const lines = [
    "<!-- ai-dev が機械チェックの結果から自動で作るファイルです。編集しないでください。 -->",
    `# 機械チェック：${featureId}`,
    "",
    `確かめた時点のコミット: ${sha || "不明"}`,
    "",
    "## 結果",
    list(r.info),
    "",
    "## 問題（承認を止めるもの）",
    list(r.errors),
    "",
    "## 警告（人が判断するもの）",
    list(r.warnings),
    "",
    "## AC とテストの対応",
    "",
    "| AC | 確認方法 | テストのファイル |",
    "| --- | --- | --- |",
    ...r.acs.map((a) => `| ${a.id} | ${a.manual ? MANUAL : AUTO} | ${a.manual && a.tests.length === 0 ? "—" : a.tests.join("<br>") || "なし"} |`),
    "",
    "## TDD の例外の記録（レビューで確かめる）",
    "",
    ...((r.exceptions || []).length
      ? [
          "back・reset-base・red の免除を使ったタスクです。テストが弱められていないか（何でも通る形になっていないか）を、差分で確かめてください。",
          "",
          "| タスク | したこと | 理由 | ファイル | 日時 |",
          "| --- | --- | --- | --- | --- |",
          ...r.exceptions.map((x) => `| ${x.task} | ${x.label} | ${(x.reason || "—").replace(/\|/g, "\\|")} | ${x.files.join("<br>") || "—"} | ${x.at.slice(0, 16)} |`),
        ]
      : ["なし"]),
  ];
  return lines.join("\n") + "\n";
}

// 結果を specs/<機能ID>/review-checks.md に書き、f.review_check に記録する。
function recordChecks(root, featureId, f, r) {
  const sha = headSha(root);
  const dest = path.join(root, "specs", featureId, "review-checks.md");
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, renderChecksMd(featureId, sha, r));
  f.review_check = { ok: r.errors.length === 0, head: sha, at: new Date().toISOString(), errors: r.errors.length, warnings: r.warnings.length, tests: r.tests || null, coverage: r.coverage ?? null };
  // 差し戻しで review_check が消えても、あとから動きを見られるように、結果の数だけを残す。
  f.check_runs = [...(f.check_runs || []), f.review_check].slice(-30);
  return dest;
}

// 記録が今のコードのものか（その後にコミットや変更があれば古い）。
function checkFresh(root, f) {
  const rc = f.review_check;
  if (!rc) return { ok: false, reason: "機械チェックをまだしていません（node review.js check）。" };
  if (!rc.ok) return { ok: false, reason: "機械チェックに問題があります（node review.js check で確かめられます）。" };
  if (rc.head !== headSha(root)) {
    // 成果物（specs/）だけのコミット（承認のコミットなど）なら、コードは変わっていない。
    const d = git(root, "diff", "--name-only", `${rc.head}..HEAD`, "--", ".", ":(exclude)specs", ":(exclude).ai-dev");
    if (d.status !== 0 || d.stdout.trim()) return { ok: false, reason: "機械チェックのあとに、コードが変わっています。もう一度 node review.js check を実行してください。" };
  }
  const dirty = dirtyFiles(root);
  if (dirty.length) return { ok: false, reason: `コミットしていない変更があります:\n${dirty.join("\n")}` };
  return { ok: true };
}

// 別の AI がレビューしたか。判定のファイルは、レビュー担当の AI だけが書ける（pre-tool.js）。
// 「確かめたコミット」のあとでコードが変わっていたら、古い判定として扱う。
function aiReviewBlocker(root, id, f) {
  const name = c.featureFile(root, id, "review-verdict.md");
  const file = path.join(root, "specs", id, name);
  if (!fs.existsSync(file)) return "別の AI のレビューがありません（ai-dev:review を呼んでください）。";
  if (!verdict.trusted(root, id, f, name)) return `${name} が、レビューする AI の書いた内容ではありません（ai-dev:review を呼び直してください。判定は編集ツールで書きます）。`;
  const text = fs.readFileSync(file, "utf8");
  if (!/^判定[:：]\s*合格\s*$/m.test(text)) return "別の AI のレビューが合格していません（review.md の指摘を直してください）。";
  const m = text.match(/^コミット[:：]\s*([0-9a-f]{7,40})\s*$/m);
  const d = m && git(root, "diff", "--name-only", `${m[1]}..HEAD`, "--", ".", ":(exclude)specs", ":(exclude).ai-dev");
  if (!d || d.status !== 0 || d.stdout.trim()) return "別の AI のレビューのあとに、コードが変わっています（ai-dev:review を呼び直してください）。";
  return null;
}

// レビュー・受け入れの「承認」を記録してよいか。問題があっても質問は出せる（人が「差し戻し」を選べるように）が、「承認」だけは記録しない。
function approvalBlocker(root, id, f, phase) {
  const fresh = checkFresh(root, f);
  if (!fresh.ok) return `${phase === "review" ? "レビュー" : "受け入れ"}の「承認」は記録できません: ${fresh.reason}`;
  if (phase === "acceptance") {
    const checks = f.acceptance_checks || {};
    const items = acceptanceItems(root, id);
    const failed = items.filter((x) => checks[x.id] && checks[x.id].result === "fail");
    if (failed.length) return `不合格の項目があるため「承認」は記録できません: ${failed.map((x) => x.id).join("・")}。直す（「差し戻し」）か、合格になるまで確かめ直してください（node state.js verify <ID> pass）。`;
    const pending = items.filter((x) => !checks[x.id]);
    if (pending.length) return `人が確認する項目に、まだ結果がありません: ${pending.map((x) => x.id).join("・")}。確かめたら node state.js verify <ID> pass|fail で記録してください。`;
  }
  if (phase === "review") {
    const open = listFindings(root, id).filter((x) => x.severity === "blocker" && unresolved(x));
    if (open.length) return `未解決の blocker があるため「承認」は記録できません: ${open.map((x) => x.id).join("・")}。直して「解決済み」にするか、「差し戻し」を選んでください。`;
    const why = aiReviewBlocker(root, id, f);
    if (why) return why;
  }
  return null;
}

// 受け入れで人が確かめる項目（人が確認する AC と、UI設計の画面確認の項目）。
function acceptanceItems(root, featureId) {
  return [
    ...listAcs(root, featureId).filter((a) => a.manual).map((a) => ({ id: a.id, kind: "AC" })),
    ...listVisualChecks(root, featureId).map((v) => ({ id: v.id, kind: "VC" })),
  ];
}

// 人が確かめた結果を記録する（result: pass | fail）。acceptance.md を作り直して、チェックと結果を反映する。
function recordVerify(root, featureId, f, itemId, result, note) {
  if (!["pass", "fail"].includes(result)) throw new Error("結果は pass か fail です。");
  if (!acceptanceItems(root, featureId).some((x) => x.id === itemId)) throw new Error(`${itemId} は、人が確認する AC でも画面確認の項目でもありません。`);
  if (result === "fail" && !note) throw new Error("不合格には理由が必要です: --reason \"何が違うか\"");
  f.acceptance_checks = { ...(f.acceptance_checks || {}), [itemId]: { result, note: note || "", at: new Date().toISOString() } };
  return writeAcceptance(root, featureId, f);
}

// 受け入れの証跡。specs/<機能ID>/acceptance.md を作る。
function writeAcceptance(root, featureId, f) {
  const acs = acsWithTests(root, featureId, f);
  const rc = f.review_check || {};
  const auto = acs.filter((a) => !a.manual);
  const manual = acs.filter((a) => a.manual);
  const open = listFindings(root, featureId).filter(unresolved);
  const visual = listVisualChecks(root, featureId);
  const checks = f.acceptance_checks || {};
  const mark = (id) => {
    const r = checks[id];
    if (!r) return ["[ ]", ""];
    const day = (r.at || "").slice(0, 10);
    return r.result === "pass" ? ["[x]", ` — ✓ 合格（${day}）${r.note ? " " + r.note : ""}`] : ["[ ]", ` — ✗ 不合格（${day}）: ${r.note}`];
  };
  const lines = [
    "<!-- ai-dev が成果物とテストから自動で作るファイルです。編集しないでください。 -->",
    `# 受け入れ：${featureId}`,
    "",
    `機械チェックのコミット: ${rc.head || "不明"}（${rc.at || "-"}）／結果: ${rc.ok ? "問題なし" : "問題あり"}`,
    "",
    "## 自動テストで確かめた AC",
    "",
    "| AC | 内容 | テストのファイル | 結果 |",
    "| --- | --- | --- | --- |",
    ...auto.map((a) => `| ${a.id} | ${a.text.replace(/\|/g, "\\|")} | ${a.tests.join("<br>") || "なし"} | ${rc.ok && a.tests.length ? "✓ 通る" : "✗"} |`),
    ...(auto.length ? [] : ["| — | | | |"]),
    "",
    "## 人が確認する AC",
    "",
    ...(manual.length ? manual.map((a) => { const [box, res] = mark(a.id); return `- ${box} ${a.id}: ${a.text}（${a.reason}）${res}`; }) : ["なし"]),
    "",
    "## 画面確認の項目（ui）",
    "",
    ...(visual.length
      ? visual.map((v) => { const [box, res] = mark(v.id); return `- ${box} ${v.id}: [${v.width}] ${v.then}（${v.method}、対象: ${v.target}）${res}`; })
      : ["なし（UI設計の流れを使っていない、または項目がない）"]),
    "",
    "## 未解決の指摘",
    "",
    ...(open.length ? open.map((x) => `- ${x.id}（${x.severity}）: ${x.text}`) : ["なし"]),
  ];
  const dest = path.join(root, "specs", featureId, "acceptance.md");
  fs.writeFileSync(dest, lines.join("\n") + "\n");
  return { dest, auto, manual, visual, bad: auto.filter((a) => a.tests.length === 0) };
}

module.exports = { parseTestCount, coversTests, acsWithTests, renderChecksMd, acceptanceItems, recordVerify, approvalBlocker, AUTO, MANUAL, listAcs, listVisualChecks, listFindings, unresolved, runChecks, recordChecks, checkFresh, writeAcceptance, parseCoverage, headSha, dirtyFiles };
