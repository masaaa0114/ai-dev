// 変更のリスク（高・低）を機械が分ける。どれかに当たれば高リスク。分からないときも高リスク。
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const c = require("./common");
const trace = require("./trace");

const PATH_RULES = [
  ["ログイン・権限", /auth|login|session|passw|permission/i],
  ["お金の計算", /payment|billing|price|invoice|money/i],
  ["個人情報・秘密情報", /secret|credential|token|(^|\/)\.env|personal/i],
  ["DB の形の変更・データの移し替え", /migrat|schema|\.sql$|(^|\/)models?(\/|\.)/i],
  ["外部サービスとのやりとり", /webhook|api[_-]?client|(^|\/)external\//i],
  ["動かす環境・自動の確認の設定", /(^|\/)(Dockerfile|docker-compose[^/]*|Makefile)$|(^|\/)\.github\/|\.(ya?ml|toml|ini)$/i],
  ["新しい部品の追加・大きな版上げ", /(^|\/)(package(-lock)?\.json|requirements[^/]*\.txt|pyproject\.toml|go\.mod|Cargo\.toml|Gemfile)$/i],
  ["AI の設定・ルール・フック・外部の道具", /(^|\/)(CLAUDE|AGENTS|REVIEW)\.md$|(^|\/)(\.claude|\.claude-plugin|\.ai-dev|hooks|agents|skills)\/|(^|\/)\.mcp\.json$/i],
];
const TEXT_RULES = [
  ["ログイン・権限", /認証|ログイン|権限|password/i],
  ["お金の計算", /金額|料金|価格|合計額|\b(price|amount)\b/i],
  ["個人情報・秘密情報", /個人情報|秘密|\b(secret|api[_-]?key)\b/i],
  ["DB の形の変更・データの移し替え", /(CREATE|ALTER|DROP)\s+TABLE|DELETE\s+FROM|マイグレーション|データの移し替え/i],
  ["外部サービスとのやりとり", /外部サービス|\bfetch\(|\brequests\.(get|post)/i],
];
const MANY_FILES = 10;
// 成果物と文書はコードではない。.ai-dev/（config.json のテストのコマンドなど）は、変えると確認がゆるむので、高リスクとして数える。
const NOT_CODE = /^(specs|docs)\/|^PATH\.md$/;

// git を実行する。
function git(root, ...args) {
  return spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

// 変えたファイルと足した行。調べられなければ null。
function diffSinceMain(root) {
  const base = ["main", "master"].find((b) => git(root, "rev-parse", "--verify", "-q", b).status === 0);
  if (!base) return null;
  const names = git(root, "-c", "core.quotepath=false", "diff", "--name-only", `${base}...HEAD`);
  const body = git(root, "diff", "-U0", `${base}...HEAD`, "--", ".", ":(exclude)specs", ":(exclude)docs", ":(exclude)PATH.md");
  if (names.status !== 0 || body.status !== 0) return null;
  return {
    files: names.stdout.split("\n").filter((x) => x && !NOT_CODE.test(x)),
    text: body.stdout.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++")).join("\n"),
  };
}

// 設計の時点では、コードがまだないので、plan.md に書かれたファイルと中身から判断する。
function fromPlan(root, id) {
  const read = (file) => {
    const p = path.join(root, "specs", id, file);
    return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : "";
  };
  const plan = read("plan.md");
  const files = trace.parseTable(trace.editBlock(plan, "files")).rows.map((r) => (r[0] || "").replace(/`/g, "").trim()).filter(Boolean);
  const blocks = (doc) => [...doc.matchAll(/<!-- EDIT:([\w-]+) -->([\s\S]*?)<!-- \/EDIT:\1 -->/g)].map((m) => m[2].split("\n").filter((l) => !/^\s*\|\s*(ID|ファイル|名前|連携先)\s*\|/.test(l)).join("\n"));
  return { files, text: [plan, read("spec.md")].flatMap(blocks).join("\n") };
}

// 変更のリスクを判断する。plan の時点は plan.md から、それ以降は main との差分から、場所・内容・ファイル数の決まりに当たるかを見る。
function assess(root, id, f, phase) {
  const reasons = [];
  if (f.risk_forced) reasons.push(`人か AI が高リスクに上げた: ${f.risk_forced}`);
  const d = phase === "plan" ? fromPlan(root, id) : diffSinceMain(root);
  if (!d || d.files.length === 0) reasons.push("変わるファイルが分からない（分からないときは高リスク）");
  else {
    const extra = ((c.loadConfig(root) || {}).risk || {}).high_paths || [];
    for (const [label, re] of PATH_RULES) {
      const hit = d.files.find((x) => re.test(x));
      if (hit) reasons.push(`${label}（${hit}）`);
    }
    for (const p of extra) {
      const hit = d.files.find((x) => x.includes(p));
      if (hit) reasons.push(`このアプリで高リスクと決めた場所（${hit}）`);
    }
    for (const [label, re] of TEXT_RULES) {
      const m = d.text.match(re);
      if (m) reasons.push(`${label}（内容に「${m[0]}」）`);
    }
    if (d.files.length > MANY_FILES) reasons.push(`多くのファイルにまたがる変更（${d.files.length}件）`);
  }
  return { level: reasons.length ? "high" : "low", reasons: [...new Set(reasons)] };
}

module.exports = { assess, diffSinceMain };
