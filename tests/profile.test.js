// 工程ごとの型（探索型・安定型）とモデルの決め方（lib/profile.js）のテスト。既定の割り当て・config での変更・間違った指定のエラーを確かめる。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const h = require("./helpers");
const { resolve } = require("../scripts/lib/profile");

test("準備した config に型の既定値が入り、plan は探索型・implement は安定型になる", () => {
  const root = h.makeProject();
  const cfg = JSON.parse(fs.readFileSync(path.join(root, ".ai-dev", "config.json"), "utf8"));
  assert.equal(cfg.profiles.stable.model, "sonnet");
  assert.equal(cfg.profiles.exploratory.model, "opus");
  const plan = JSON.parse(h.node(root, "profile.js", ["show", "plan"]).out);
  assert.equal(plan.profile, "exploratory");
  assert.equal(plan.model, "opus");
  const impl = JSON.parse(h.node(root, "profile.js", ["show", "implement"]).out);
  assert.equal(impl.profile, "stable");
  assert.equal(impl.model, "sonnet");
});

test("config で工程の型とモデルを変えられる", () => {
  const cfg = { phase_profiles: { spec: "exploratory" }, profiles: { exploratory: { model: "claude-opus-5-5" } } };
  const r = resolve(cfg, "spec");
  assert.equal(r.profile, "exploratory");
  assert.equal(r.model, "claude-opus-5-5");
});

test("存在しない工程・型・割り当てなしは分かるエラーになる", () => {
  assert.throws(() => resolve({}, "nothing"), /工程名/);
  assert.throws(() => resolve({ phase_profiles: { plan: "x" } }, "plan"), /profiles にありません/);
  assert.throws(() => resolve({}, "request"), /割り当てられていません/);
});
