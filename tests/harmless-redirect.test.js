// 害のないリダイレクト（2>/dev/null など）が付いた、読むだけのコマンドを止めないこと。本当の書きこみは止めること（PRE-17・PRE-19・G-09）。
const test = require("node:test");
const assert = require("node:assert/strict");
const h = require("./helpers");
const { dropHarmlessRedirects } = require("../scripts/lib/fences");

const VERDICT = "specs/001-login/plan-verdict.md";
const REVIEW = "specs/001-login/review-verdict.md";
const TPL = ".ai-dev/templates";

const root = h.makeProject();
assert.equal(h.node(root, "state.js", ["new", "login"]).code, 0);
// コマンドを PreToolUse のフックに渡し、止められたかを返す。
const run = (command, tool = "Bash") => h.hook(root, "pre-tool.js", { tool_name: tool, tool_input: { command } });

test("害のないリダイレクト: 判定ファイルとテンプレートを読むだけなら止めない", () => {
  for (const [cmd, tool] of [
    [`cat ${VERDICT} 2>/dev/null`],
    [`cat ${REVIEW} 2> /dev/null || echo none`],
    [`cat ${VERDICT} 2>&1`],
    [`grep -q 合格 ${VERDICT} >/dev/null 2>&1`],
    [`bash -c "cat ${VERDICT} 2>/dev/null"`],
    [`ls ${TPL} 2>/dev/null`],
    [`ls ${TPL} &>/dev/null`],
    [`x=$(ls ${TPL} 2>/dev/null)`],
    [`Get-Content ${VERDICT} 2>$null`, "PowerShell"],
    [`Get-ChildItem ${TPL} 2>$null; echo done`, "PowerShell"],
    [`dir .ai-dev\\templates >nul 2>&1`, "PowerShell"],
  ]) {
    const r = run(cmd, tool);
    assert.equal(r.denied, false, `${cmd}: ${r.reason}`);
  }
});

test("害のないリダイレクト: 付いていても、本当の書きこみは止める", () => {
  for (const [cmd, tool] of [
    [`echo x > ${VERDICT}`],
    [`echo x > ${VERDICT} 2>/dev/null`],
    [`echo x 2>&1 >> ${REVIEW}`],
    [`cat a.md 2>/dev/null | tee ${VERDICT}`],
    [`cd specs/001-login && touch plan-verdict.md 2>/dev/null`],
    [`touch ${TPL}/a.md`],
    [`touch ${TPL}/a.md 2>/dev/null`],
    [`echo x > ${TPL}/a.md 2>/dev/null`],
    [`rm ${TPL}/spec.md 2>/dev/null`],
    [`Set-Content ${TPL}/a.md x 2>$null`, "PowerShell"],
    // bash の $null は空の変数なので、つなげると守る場所に書ける
    [`echo x >$null"${TPL}/a.md"`],
    [`echo x >$null'${VERDICT}'`],
    [`null=${TPL}/a.md; echo x >$null`],
    [`read null <<< ${VERDICT}; echo x >$null`],
  ]) {
    assert.equal(run(cmd, tool).denied, true, cmd);
  }
});

test("dropHarmlessRedirects: 害のないものだけを外し、ほかの > は残す", () => {
  for (const s of ["a 2>/dev/null", "a >/dev/null 2>&1", "a &>/dev/null", "a 2>$null", "a >nul", "a 2>>/dev/null", "`a 2>/dev/null`"]) {
    assert.doesNotMatch(dropHarmlessRedirects(s), />/, s);
  }
  for (const s of ["a > b", "a >nul.txt", "a >/dev/null2", 'a >$null"b"', "a >$null/b", 'a >&2"b"', "a >&2b", "for null in b; do a >$null; done"]) {
    assert.match(dropHarmlessRedirects(s), />/, s);
  }
});
