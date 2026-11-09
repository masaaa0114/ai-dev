#!/usr/bin/env node
// audit: 作成済みのアプリが「要望書の要求」を満たしているか、コードに不具合がないかを、段階ごとに確かめる道具。
// 依存なし（Node だけで動く）。状態は <アプリ>/.audit/state.json。直接は編集せず、このコマンドで変える。
//
//   init [--request <要望書>] [--test <cmd>] [--lint <cmd>]   準備（.audit/ を作る）
//   status                                                  今の段階・残りを見る
//   item add <want|out|note> <本文>                          要望書から切り出した要求を登録
//   item verdict <ID> <met|partial|missing|unclear|ok|violated> [根拠 file:行]
//   item list
//   check                                                   構文・テスト・lint を実際に動かす
//   files [--next N]                                        レビュー対象のコードと、未レビュー分
//   reviewed <file...>                                      レビューし終えたファイルを記録
//   finding add <high|medium|low> <req|bug> <場所> <本文> [--item R-01]
//   finding fix <ID> [メモ]  /  finding defer <ID> <理由>    直した（コミット済み必須）／先送り
//   finding list
//   stage done                                              今の段階を閉じて次へ
//   report                                                  .audit/report.md を作る
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");

const STAGES = [
  ["intake", "要望書の読み込み"],
  ["requirements", "要求の充足チェック"],
  ["mechanical", "機械チェック（構文・テスト・lint）"],
  ["bugs", "コードの不具合レビュー"],
  ["final", "最終確認"],
];
const KIND_PREFIX = { want: "R", out: "X", note: "N" };
const VERDICTS = { want: ["met", "partial", "missing", "unclear"], out: ["ok", "violated"], note: ["met", "partial", "missing", "unclear"] };
const SRC_EXT = /\.(js|mjs|cjs|jsx|ts|tsx|html|css|vue|svelte|py|rb|php|go|rs|java|kt|cs|c|cpp|h)$/i;
const SKIP = /(^|\/)(node_modules|\.audit|\.claude|\.git|specs|docs|dist|build|coverage|tests?|__tests__)\//;
const TESTFILE = /\.(test|spec)\.[a-z]+$/i;

const out = (s = "") => console.log(s);
function fail(msg) {
  console.error(`[audit] ${msg}`);
  process.exit(1);
}

function findRoot(from) {
  let d = path.resolve(process.env.AUDIT_ROOT || from);
  for (;;) {
    if (fs.existsSync(path.join(d, ".audit", "state.json"))) return d;
    const p = path.dirname(d);
    if (p === d) return null;
    d = p;
  }
}
const stateFile = (root) => path.join(root, ".audit", "state.json");
const load = (root) => JSON.parse(fs.readFileSync(stateFile(root), "utf8"));
const save = (root, s) => fs.writeFileSync(stateFile(root), JSON.stringify(s, null, 2) + "\n");
const rel = (root, p) => path.relative(root, p).split(path.sep).join("/");

function git(root, ...a) {
  return spawnSync("git", a, { cwd: root, encoding: "utf8" });
}
function head(root) {
  const r = git(root, "rev-parse", "HEAD");
  return r.status === 0 ? r.stdout.trim() : null;
}
function dirty(root) {
  const r = git(root, "status", "--porcelain", "--", ".", ":(exclude).audit", ":(exclude).claude");
  return r.status === 0 ? r.stdout.split(/\r?\n/).filter(Boolean) : [];
}

function run(root, cmd) {
  const r = spawnSync(cmd, { cwd: root, shell: true, encoding: "utf8", timeout: 5 * 60 * 1000 });
  const tail = `${r.stdout || ""}${r.stderr || ""}`.trim().split(/\r?\n/).slice(-15).join("\n");
  return { code: r.status, broken: !!r.error || r.status === null, tail };
}

function listFiles(root) {
  let all;
  const g = git(root, "ls-files", "-co", "--exclude-standard");
  if (g.status === 0) all = g.stdout.split(/\r?\n/).filter(Boolean);
  else {
    all = [];
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) {
          if (!/^(node_modules|\.git|\.audit|\.claude)$/.test(e.name)) walk(p);
        } else all.push(rel(root, p));
      }
    };
    walk(root);
  }
  return all.filter((f) => SRC_EXT.test(f) && !SKIP.test(f) && !TESTFILE.test(f) && fs.existsSync(path.join(root, f))).sort();
}

function findRequests(root) {
  const found = [];
  const specs = path.join(root, "specs");
  if (fs.existsSync(specs)) for (const d of fs.readdirSync(specs)) if (fs.existsSync(path.join(specs, d, "request.md"))) found.push(`specs/${d}/request.md`);
  for (const f of ["request.md", "要望書.md", "docs/request.md", "docs/要望書.md"]) if (fs.existsSync(path.join(root, f))) found.push(f);
  return found;
}

function guessCommands(root) {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).scripts || {};
    return { test: s.test && !/no test specified/.test(s.test) ? "npm test" : "", lint: s.lint ? "npm run lint" : "" };
  } catch {
    return { test: "", lint: "" };
  }
}

function flag(args, name) {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
}

const nextStage = (s) => STAGES.find(([id]) => !s.done.includes(id));
const openSerious = (s, stage) => s.findings.filter((f) => f.state === "open" && f.severity !== "low" && (!stage || f.stage === stage));
const checkFresh = (root, s) => s.check && s.check.ok && s.check.sha === head(root);

// 段階を閉じてよいかの判定。問題があれば文の配列を返す。
function gate(root, s, id) {
  const p = [];
  for (const f of openSerious(s, id === "final" ? null : id)) p.push(`未対応の指摘 ${f.id}（${f.severity}）: ${f.text}`);
  if (id === "intake") {
    if (!s.items.some((i) => i.kind === "want")) p.push("要求（want）が1件も登録されていません。");
  }
  if (id === "requirements") {
    for (const i of s.items) {
      if (!i.verdict) p.push(`${i.id} の判定がありません: ${i.text}`);
      else if (i.verdict === "unclear") p.push(`${i.id} が unclear のままです（人に確認して判定し直す）`);
    }
  }
  if (id === "mechanical") {
    if (!s.check) p.push("check を実行していません。");
    else if (!checkFresh(root, s)) p.push("check が通っていないか、そのあとにコミットが進んでいます。もう一度 check を実行してください。");
  }
  if (id === "bugs") {
    const left = listFiles(root).filter((f) => !s.reviewed[f]);
    if (left.length) p.push(`未レビューのファイルが ${left.length} 件あります: ${left.slice(0, 5).join(", ")}${left.length > 5 ? " …" : ""}`);
  }
  if (id === "final") {
    if (!checkFresh(root, s)) p.push("最終の check がありません（直したあとにもう一度 check を実行）。");
    for (const i of s.items) {
      const handled = s.findings.some((f) => f.item === i.id && f.state !== "open");
      if (i.kind !== "out" && ["partial", "missing"].includes(i.verdict) && !handled) p.push(`${i.id} は ${i.verdict} のままで、対応済み・先送りの指摘もありません（直して判定を更新する）。`);
      if (i.kind === "out" && i.verdict === "violated" && !handled) p.push(`${i.id} は「やらないこと」に反しています。`);
    }
  }
  return p;
}

function status(root, s) {
  const cur = nextStage(s);
  out(`アプリ: ${root}`);
  out(`要望書: ${s.request}   test: ${s.config.test || "—"}   lint: ${s.config.lint || "—"}`);
  for (const [id, name] of STAGES) out(`  ${s.done.includes(id) ? "✔" : cur && cur[0] === id ? "▶" : "·"} ${id}  ${name}`);
  const open = s.findings.filter((f) => f.state === "open");
  const n = (sev) => open.filter((f) => f.severity === sev).length;
  out(`指摘: 未対応 ${open.length}（high ${n("high")} / medium ${n("medium")} / low ${n("low")}）`);
  if (!cur) return out("すべての段階が終わりました。`report` で報告書を作れます。");
  out(`\n今の段階: ${cur[0]}（${cur[1]}）`);
  const g = gate(root, s, cur[0]);
  out(g.length ? `閉じる前に必要なこと:\n- ${g.join("\n- ")}` : "この段階は閉じられます（`stage done`）。");
}

function cmdInit(root, args) {
  const guess = guessCommands(root);
  const request = flag(args, "request");
  const test = flag(args, "test") ?? guess.test;
  const lint = flag(args, "lint") ?? guess.lint;
  if (fs.existsSync(stateFile(root))) fail("すでに準備済みです（.audit/state.json があります）。やり直すときは、人が .audit/ を消してください。");
  let req = request;
  if (req) {
    if (!fs.existsSync(path.join(root, req))) fail(`要望書が見つかりません: ${req}`);
  } else {
    const found = findRequests(root);
    if (found.length === 1) req = found[0];
    else if (found.length > 1) fail(`要望書の候補が複数あります。--request で選んでください:\n  ${found.join("\n  ")}`);
    else fail("要望書が見つかりません。--request <パス> で指定してください。");
  }
  fs.mkdirSync(path.join(root, ".audit"), { recursive: true });
  save(root, { version: 1, request: req, config: { test, lint }, done: [], items: [], findings: [], reviewed: {}, check: null });
  out(`[audit] 準備しました。要望書: ${req} / test: ${test || "なし"} / lint: ${lint || "なし"}`);
  if (!test) out("  test コマンドがありません。--test で指定すると、機械チェックでテストも動かします。");
  if (git(root, "rev-parse", "--is-inside-work-tree").status !== 0) out("  git のリポジトリではありません。修正をコミットで区切るため、git init を勧めます。");
}

function cmdItem(root, s, args) {
  const [sub, ...rest] = args;
  if (sub === "add") {
    const [kind, ...t] = rest;
    if (!VERDICTS[kind]) fail("使い方: item add <want|out|note> <本文>");
    const text = t.join(" ").trim();
    if (!text) fail("本文が空です。");
    const id = `${KIND_PREFIX[kind]}-${String(s.items.filter((i) => i.kind === kind).length + 1).padStart(2, "0")}`;
    s.items.push({ id, kind, text, verdict: null, evidence: "" });
    save(root, s);
    return out(`[audit] ${id} を登録しました。`);
  }
  if (sub === "verdict") {
    const [id, v, ...ev] = rest;
    const it = s.items.find((i) => i.id === id);
    if (!it) fail(`${id} という要求はありません。`);
    if (!VERDICTS[it.kind].includes(v)) fail(`${id}（${it.kind}）の判定は ${VERDICTS[it.kind].join("/")} のどれかです。`);
    const evidence = ev.join(" ").trim();
    if (["met", "ok"].includes(v) && !evidence) fail("met/ok には根拠（file:行、または確かめた方法）が必要です。");
    it.verdict = v;
    it.evidence = evidence;
    save(root, s);
    return out(`[audit] ${id} = ${v}`);
  }
  if (sub === "list") return s.items.forEach((i) => out(`${i.id} [${i.kind}] ${i.verdict || "未判定"}  ${i.text}${i.evidence ? `  ← ${i.evidence}` : ""}`));
  fail("使い方: item add|verdict|list");
}

function addFinding(root, s, severity, kind, place, text, item, stage) {
  const id = `F-${String(s.findings.length + 1).padStart(2, "0")}`;
  s.findings.push({ id, stage: stage || (nextStage(s) || ["final"])[0], severity, kind, place, text, item: item || null, state: "open", note: "", foundAt: head(root) });
  return id;
}

function cmdCheck(root, s) {
  const problems = [];
  const info = [];
  const js = listFiles(root).filter((f) => /\.(js|mjs|cjs)$/.test(f));
  for (const f of js) {
    const r = spawnSync(process.execPath, ["--check", path.join(root, f)], { encoding: "utf8" });
    if (r.status !== 0) problems.push({ place: f, text: `構文エラー: ${(r.stderr || "").split(/\r?\n/).find((l) => /Error/.test(l)) || "node --check が失敗"}` });
  }
  info.push(`構文チェック: JS ${js.length} ファイル`);
  for (const [name, cmd] of [["テスト", s.config.test], ["lint", s.config.lint]]) {
    if (!cmd) {
      info.push(`${name}: コマンド未設定（確かめていません）`);
      continue;
    }
    const r = run(root, cmd);
    if (r.broken) problems.push({ place: cmd, text: `${name}のコマンドを実行できません: ${r.tail}` });
    else if (r.code !== 0) problems.push({ place: cmd, text: `${name}が通りません（終了コード ${r.code}）: ${r.tail.split(/\r?\n/).slice(-4).join(" ⏎ ")}` });
    else info.push(`${name}: 通る`);
  }
  s.check = { sha: head(root), at: new Date().toISOString(), ok: problems.length === 0 };
  // 失敗は、同じ内容の未対応の指摘がなければ自動で指摘にする（今の段階に属する）。
  for (const p of problems) {
    if (!s.findings.some((f) => f.state === "open" && f.place === p.place && f.text === p.text)) addFinding(root, s, "high", "bug", p.place, p.text, null, (nextStage(s) || ["final"])[0]);
  }
  save(root, s);
  info.forEach((x) => out(`  ${x}`));
  out(problems.length ? `[audit] 機械チェック: 問題 ${problems.length} 件（指摘にしました）` : "[audit] 機械チェック: 問題なし");
  if (problems.length) process.exitCode = 1;
}

function cmdFinding(root, s, args) {
  const [sub, ...rest] = args;
  if (sub === "add") {
    const item = flag(rest, "item");
    const [severity, kind, place, ...t] = rest;
    if (!["high", "medium", "low"].includes(severity) || !["req", "bug"].includes(kind) || !place || !t.length) fail("使い方: finding add <high|medium|low> <req|bug> <場所> <本文> [--item R-01]");
    if (item && !s.items.some((i) => i.id === item)) fail(`${item} という要求はありません。`);
    const id = addFinding(root, s, severity, kind, place, t.join(" "), item);
    save(root, s);
    return out(`[audit] ${id} を登録しました（${severity}）。`);
  }
  if (sub === "fix" || sub === "defer") {
    const [id, ...note] = rest;
    const f = s.findings.find((x) => x.id === id);
    if (!f) fail(`${id} という指摘はありません。`);
    if (f.state !== "open") fail(`${id} はすでに ${f.state} です。`);
    if (sub === "defer") {
      if (!note.length) fail("先送りには理由が必要です。人の了承を得たうえで、理由を書いてください。");
      f.state = "deferred";
    } else {
      if (head(root)) {
        if (dirty(root).length) fail("コミットしていない変更があります。直したらコミットしてから fix を記録してください。");
        if (head(root) === f.foundAt) fail("指摘を見つけたときからコミットが進んでいません。直した内容をコミットしてください。");
      }
      f.state = "fixed";
    }
    f.note = note.join(" ");
    f.closedAt = head(root);
    save(root, s);
    return out(`[audit] ${id} を ${f.state} にしました。${f.state === "fixed" ? "直したあとは check を実行してください。" : ""}`);
  }
  if (sub === "list") return s.findings.forEach((f) => out(`${f.id} [${f.severity}/${f.kind}/${f.stage}] ${f.state}  ${f.place}  ${f.text}${f.note ? `  （${f.note}）` : ""}`));
  fail("使い方: finding add|fix|defer|list");
}

function cmdFiles(root, s, args) {
  const n = Number(flag(args, "next"));
  const all = listFiles(root);
  const left = all.filter((f) => !s.reviewed[f]);
  if (n > 0) return left.slice(0, n).forEach((f) => out(f));
  out(`レビュー対象 ${all.length} 件 / 未レビュー ${left.length} 件`);
  all.forEach((f) => out(`${s.reviewed[f] ? "✔" : "·"} ${f}`));
}

function cmdReviewed(root, s, files) {
  if (!files.length) fail("使い方: reviewed <file...>");
  const all = listFiles(root);
  for (const f of files) {
    const k = f.split(path.sep).join("/");
    if (!all.includes(k)) fail(`${f} はレビュー対象のファイルではありません（files で確認）。`);
    s.reviewed[k] = crypto.createHash("sha1").update(fs.readFileSync(path.join(root, k))).digest("hex").slice(0, 8);
  }
  save(root, s);
  out(`[audit] ${files.length} 件をレビュー済みにしました。`);
}

function cmdStage(root, s, args) {
  if (args[0] !== "done") fail("使い方: stage done");
  const cur = nextStage(s);
  if (!cur) return out("すべての段階が終わっています。");
  const g = gate(root, s, cur[0]);
  if (g.length) fail(`${cur[0]} はまだ閉じられません:\n- ${g.join("\n- ")}`);
  s.done.push(cur[0]);
  save(root, s);
  const n = nextStage(s);
  out(`[audit] ${cur[0]}（${cur[1]}）を閉じました。${n ? `次は ${n[0]}（${n[1]}）。` : "すべて終わりました。`report` を作ってください。"}`);
}

function cmdReport(root, s) {
  const esc = (x) => String(x).replace(/\|/g, "\\|");
  const cnt = (st) => s.findings.filter((f) => f.state === st).length;
  const L = ["# audit 報告書", "", `- 作成: ${new Date().toISOString().slice(0, 10)}`, `- 要望書: ${s.request}`, `- 段階: ${s.done.length}/${STAGES.length} 完了`, `- 指摘: 合計 ${s.findings.length}（修正済み ${cnt("fixed")} / 先送り ${cnt("deferred")} / 未対応 ${cnt("open")}）`, ""];
  L.push("## 要求の充足", "", "| ID | 種別 | 判定 | 内容 | 根拠 |", "| --- | --- | --- | --- | --- |");
  for (const i of s.items) L.push(`| ${i.id} | ${i.kind} | ${i.verdict || "未判定"} | ${esc(i.text)} | ${esc(i.evidence)} |`);
  L.push("", "## 指摘", "", "| ID | 重大度 | 種別 | 段階 | 場所 | 内容 | 状態 |", "| --- | --- | --- | --- | --- | --- | --- |");
  for (const f of s.findings) L.push(`| ${f.id} | ${f.severity} | ${f.kind} | ${f.stage} | ${esc(f.place)} | ${esc(f.text)} | ${f.state}${f.note ? `（${esc(f.note)}）` : ""} |`);
  L.push("");
  fs.writeFileSync(path.join(root, ".audit", "report.md"), L.join("\n"));
  out("[audit] .audit/report.md を作りました。");
}

const [cmd, ...args] = process.argv.slice(2);
if (!cmd) fail("使い方は、このファイル先頭のコメントを参照してください。");
if (cmd === "init") cmdInit(path.resolve(process.env.AUDIT_ROOT || process.cwd()), args);
else {
  const root = findRoot(process.cwd());
  if (!root) fail("準備していません。`node .audit/bin/audit.js init` を先に実行してください。");
  const s = load(root);
  const table = {
    status: () => status(root, s),
    item: () => cmdItem(root, s, args),
    check: () => cmdCheck(root, s),
    files: () => cmdFiles(root, s, args),
    reviewed: () => cmdReviewed(root, s, args),
    finding: () => cmdFinding(root, s, args),
    stage: () => cmdStage(root, s, args),
    report: () => cmdReport(root, s),
  };
  if (!table[cmd]) fail(`知らないコマンドです: ${cmd}`);
  table[cmd]();
}
