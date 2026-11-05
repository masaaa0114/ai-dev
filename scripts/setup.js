#!/usr/bin/env node
// 初めて使うときの準備（7-3）。
//
//   node setup.js detect                     前提を確かめ、config.json の案を JSON で表示する（ファイルは作らない）
//   node setup.js apply [--set key=value]... 準備をする。--set で案の値を上書きする（例: --set test_command="npm test"）
//
// コミットはしない。/dev が中身を人に見せてからコミットする。
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const PLUGIN_TEMPLATES = path.join(__dirname, "..", "templates");
const GITIGNORE_LINES = [".ai-dev/state.json", ".ai-dev/hook-errors.log", "PATH.md", ".claude/worktrees/"];
const DENY_RULES = [
  "Bash(git push *)",
  "PowerShell(git push *)",
  "Edit(./.ai-dev/state.json)",
  "Edit(./.ai-dev/templates/**)",
];

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", shell: false });
  return { ok: r.status === 0, out: ((r.stdout || "") + (r.stderr || "")).trim(), missing: !!r.error };
}

function detect(root) {
  const checks = {
    git_repo: run("git", ["rev-parse", "--is-inside-work-tree"], root).ok,
    node: process.version,
    gh_auth: (() => {
      const r = run("gh", ["auth", "status"], root);
      return r.missing ? "gh がインストールされていません" : r.ok ? "ログイン済み" : "未ログイン（人が gh auth login を1回だけ行ってください）";
    })(),
  };
  const config = {
    merge_by: "human",
    max_parallel: 3,
    test_command: "",
    lint_command: "",
    coverage_min: 80,
    coverage_command: "",
    profiles: {
      stable: { label: "安定型", model: "sonnet", style: "答えのあるものを、正確さと再現性を重視して作る。推測で埋めず、根拠のある案を1つ出す。迷う点は人への質問に書く。" },
      exploratory: { label: "探索型", model: "opus", style: "答えのないものを、複数の案を出して比べる。案ごとに利点・欠点・没案の理由を示し、推奨を1つ添える。決めるのは人。" },
    },
    phase_profiles: { requirements: "stable", spec: "stable", plan: "exploratory", tasks: "stable", implement: "stable", review: "stable" },
    branch_rules: { feature: "feature/{NNN}-{slug}", task: "task/{NNN}-T-{xx}" },
  };
  const reasons = {};
  const pyproject = path.join(root, "pyproject.toml");
  const pkg = path.join(root, "package.json");
  if (fs.existsSync(pyproject)) {
    const t = fs.readFileSync(pyproject, "utf8");
    if (/pytest/.test(t)) {
      config.test_command = "python -m pytest";
      reasons.test_command = "pyproject.toml に pytest がある";
    }
    if (/pytest-cov/.test(t)) {
      config.coverage_command = "python -m pytest --cov";
      reasons.coverage_command = "pyproject.toml に pytest-cov がある";
    }
    if (/ruff/.test(t)) {
      config.lint_command = "python -m ruff check .";
      reasons.lint_command = "pyproject.toml に ruff がある";
    }
  }
  if (fs.existsSync(pkg)) {
    const s = (JSON.parse(fs.readFileSync(pkg, "utf8")).scripts || {});
    if (s.test && !config.test_command) {
      config.test_command = "npm test";
      reasons.test_command = "package.json に test スクリプトがある";
    }
    const deps = { ...(JSON.parse(fs.readFileSync(pkg, "utf8")).devDependencies || {}) };
    if (!config.coverage_command && s.coverage) {
      config.coverage_command = "npm run coverage";
      reasons.coverage_command = "package.json に coverage スクリプトがある";
    } else if (!config.coverage_command && deps.c8 && s.test) {
      config.coverage_command = "npx c8 npm test";
      reasons.coverage_command = "package.json に c8 がある";
    }
    if (s.lint && !config.lint_command) {
      config.lint_command = "npm run lint";
      reasons.lint_command = "package.json に lint スクリプトがある";
    }
  }
  if (!config.test_command) reasons.test_command = "見つからなかった（人に聞く）";
  if (!config.lint_command) reasons.lint_command = "見つからなかった（人に聞く）";
  reasons.coverage_min = "標準の値 [推定]";
  reasons.profiles = "標準の値（安定型=sonnet、探索型=opus）";
  reasons.phase_profiles = "標準の値（plan だけ探索型、ほかは安定型）";
  if (!config.coverage_command) reasons.coverage_command = "見つからなかった（空のままだとカバレッジは未計測の警告になる。人に聞く）";
  return { checks, config, reasons };
}

function parseSets(args) {
  const out = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] !== "--set") continue;
    const kv = args[++i] || "";
    const eq = kv.indexOf("=");
    if (eq < 0) throw new Error(`--set は key=value の形で指定してください: ${kv}`);
    const key = kv.slice(0, eq);
    const raw = kv.slice(eq + 1);
    let value = raw;
    try {
      value = JSON.parse(raw);
    } catch {
      // 文字列のまま使う
    }
    out[key] = value;
  }
  return out;
}

function appendLines(file, lines) {
  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const have = new Set(text.split(/\r?\n/).map((l) => l.trim()));
  const add = lines.filter((l) => !have.has(l));
  if (add.length === 0) return [];
  const sep = text && !text.endsWith("\n") ? "\n" : "";
  fs.writeFileSync(file, text + sep + (text ? "\n# ai-dev\n" : "# ai-dev\n") + add.join("\n") + "\n");
  return add;
}

function mergeDeny(file) {
  const settings = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  settings.permissions = settings.permissions || {};
  const deny = settings.permissions.deny || [];
  const add = DENY_RULES.filter((r) => !deny.includes(r));
  settings.permissions.deny = [...deny, ...add];
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(settings, null, 2) + "\n");
  return add;
}

function writeIfMissing(file, text) {
  if (fs.existsSync(file)) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return true;
}

function apply(root, sets) {
  const aiDev = path.join(root, ".ai-dev");
  const configFile = path.join(aiDev, "config.json");
  if (fs.existsSync(configFile)) throw new Error(".ai-dev/config.json はすでにあります（準備済み）。");
  const { config } = detect(root);
  Object.assign(config, sets);
  const done = [];
  fs.mkdirSync(aiDev, { recursive: true });
  fs.writeFileSync(configFile, JSON.stringify(config, null, 2) + "\n");
  done.push(".ai-dev/config.json を作りました");

  const tplDir = path.join(aiDev, "templates");
  fs.mkdirSync(tplDir, { recursive: true });
  for (const f of fs.readdirSync(PLUGIN_TEMPLATES)) {
    if (writeIfMissing(path.join(tplDir, f), fs.readFileSync(path.join(PLUGIN_TEMPLATES, f), "utf8"))) done.push(`テンプレート .ai-dev/templates/${f} をコピーしました`);
  }
  const ign = appendLines(path.join(root, ".gitignore"), GITIGNORE_LINES);
  if (ign.length) done.push(`.gitignore に追記しました: ${ign.join(", ")}`);
  const deny = mergeDeny(path.join(root, ".claude", "settings.json"));
  if (deny.length) done.push(`.claude/settings.json の deny に追記しました: ${deny.join(", ")}`);
  if (writeIfMissing(path.join(root, "specs", "constitution.md"), "# constitution\n\nこのプロジェクトで決まったルールだけを書きます。\n")) done.push("specs/constitution.md を作りました");
  if (writeIfMissing(path.join(root, "docs", "decisions.md"), "# 決定事項（機能をまたぐもの）\n\n| 日付 | 決定 | 理由 | 没案 | 決定者 |\n| --- | --- | --- | --- | --- |\n")) done.push("docs/decisions.md を作りました");

  const common = require("./lib/common");
  common.saveState(root, common.emptyState());
  done.push(".ai-dev/state.json と PATH.md を作りました（どちらも git では管理しません）");
  return done;
}

function main() {
  const [cmd, ...args] = process.argv.slice(2);
  const root = path.resolve(process.env.CLAUDE_PROJECT_DIR || process.cwd());
  try {
    if (cmd === "detect") console.log(JSON.stringify(detect(root), null, 2));
    else if (cmd === "apply") console.log(apply(root, parseSets(args)).map((l) => `[ai-dev] ${l}`).join("\n"));
    else throw new Error("使い方: setup.js detect | apply [--set key=value]...");
  } catch (err) {
    console.error(`[ai-dev] ${err.message}`);
    process.exit(1);
  }
}

if (require.main === module) main();
module.exports = { detect, apply, DENY_RULES, GITIGNORE_LINES };
