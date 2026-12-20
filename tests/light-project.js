// テスト用: 準備を 1 回だけ行い、あとはコピーして使う軽いプロジェクト。途中の工程は state.json を直接作って始める（速さのため）。
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("node:assert/strict");
const h = require("./helpers");
const { render } = require("../scripts/lib/lock");

const ID = "001-login";
const TEMPLATES = path.join(__dirname, "..", "templates");
const DONE = { step: "done", history: ["start", "red", "green", "refactor"].map((event) => ({ event, at: "2026-12-20T00:00:00.000Z" })) };

// プロジェクトの中にファイルを書く。フォルダがなければ作る。
function write(root, rel, text) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

// すべての変更をコミットする。
function commitAll(root, msg) {
  h.git(root, "add", "-A");
  const r = h.git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", msg);
  assert.equal(r.status, 0, r.stderr);
}

let base = null;
// 準備のファイルは main に入れ、機能ブランチで 001-login の要望書を書き始めたところ。
function lightProject() {
  if (!base) {
    base = h.makeProject();
    const cfg = path.join(base, ".ai-dev", "config.json");
    fs.writeFileSync(cfg, JSON.stringify({ ...JSON.parse(fs.readFileSync(cfg, "utf8")), test_command: "node -e 0" }, null, 2));
    h.git(base, "branch", "-M", "main");
    commitAll(base, "準備");
    const r = h.node(base, "state.js", ["new", "login"]);
    assert.equal(r.code, 0, r.err);
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-dev-light-"));
  fs.cpSync(base, root, { recursive: true });
  return root;
}

// state.json の 001-login を書きかえる。
function edit(root, change) {
  const file = path.join(root, ".ai-dev", "state.json");
  const state = JSON.parse(fs.readFileSync(file, "utf8"));
  change(state.features[ID], state);
  fs.writeFileSync(file, JSON.stringify(state, null, 2));
}

// state.json の 001-login の記録を返す。
const feature = (root) => h.state(root).features[ID];

// 今のひな形から成果物を作る。blocks は { EDIT の名前: 中身 }。
function doc(root, file, blocks = {}) {
  let text = render(fs.readFileSync(path.join(TEMPLATES, file), "utf8").replace(/\r\n/g, "\n"), { NNN: "001", feature: ID });
  for (const [name, body] of Object.entries(blocks)) {
    const re = new RegExp(`(<!-- EDIT:${name} -->\\n)[\\s\\S]*?(<!-- /EDIT:${name} -->)`);
    assert.match(text, re, `${file} に ${name} がある`);
    text = text.replace(re, (m, a, z) => `${a}${body}\n${z}`);
  }
  write(root, `specs/${ID}/${file}`, text);
}

// 指定の工程を作業中にする。
function at(root, phase, extra = {}) {
  edit(root, (f) => Object.assign(f, { phase, status: "in_progress" }, extra));
}

// 実装まで終えて、レビューを始めたところ。srcFiles は main からの差分になる製品コード。
function inReview(srcFiles = ["src/a.js"]) {
  const root = lightProject();
  doc(root, "requirements.md");
  doc(root, "review.md");
  for (const f of srcFiles) write(root, f, "module.exports = 1;\n");
  write(root, "tests/a.test.js", "// 001-AC-01-01 001-AC-01-02 001-AC-01-03\n");
  commitAll(root, "実装");
  at(root, "review", { approved: ["request", "requirements", "spec", "plan", "tasks", "implement"], tdd: { "001-T-01": DONE } });
  return root;
}

module.exports = { ID, DONE, write, commitAll, lightProject, edit, feature, doc, at, inReview };
