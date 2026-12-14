// 工程ごとの「型」（探索型・安定型）と、使うモデルを決める。
const { PHASES } = require("./common");

const DEFAULT_PROFILES = {
  stable: {
    label: "安定型",
    model: "sonnet",
    style: "答えのあるものを、正確さと再現性を重視して作る。推測で埋めず、根拠のある案を1つ出す。迷う点は人への質問に書く。",
  },
  exploratory: {
    label: "探索型",
    model: "opus",
    style: "答えのないものを、複数の案を出して比べる。案ごとに利点・欠点・没案の理由を示し、推奨を1つ添える。決めるのは人。",
  },
};

const DEFAULT_PHASE_PROFILES = {
  requirements: "stable",
  spec: "stable",
  plan: "exploratory",
  tasks: "stable",
  implement: "stable",
  review: "stable",
  ui: "exploratory",
};

// config.json の値を、足りないところだけ既定値で補う。
function resolve(config, phase) {
  const cfg = config || {};
  const profiles = { ...DEFAULT_PROFILES, ...(cfg.profiles || {}) };
  const own = { ...(cfg.phase_profiles || {}) };
  if (own.design && !own.ui) own.ui = own.design; // 改名前の config.json
  const map = { ...DEFAULT_PHASE_PROFILES, ...own };
  if (!PHASES.includes(phase) && phase !== "ui") throw new Error(`工程名が正しくありません: ${phase}（${[...PHASES, "ui"].join("・")} のどれか）`);
  const name = map[phase];
  if (!name) throw new Error(`工程 ${phase} に型が割り当てられていません（モデルを使うのは ${Object.keys(DEFAULT_PHASE_PROFILES).join("・")}）`);
  const p = profiles[name];
  if (!p) throw new Error(`型 ${name} が profiles にありません`);
  if (!p.model) throw new Error(`型 ${name} に model がありません`);
  return { phase, profile: name, label: p.label || name, model: p.model, style: p.style || "" };
}

module.exports = { resolve, DEFAULT_PROFILES, DEFAULT_PHASE_PROFILES };
