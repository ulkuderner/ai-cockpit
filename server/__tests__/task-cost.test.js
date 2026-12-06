/**
 * @file Tests for binding agent sessions to a community task by branch name or task worktree folder.
 * @author Caglar Ulkuderner
 */

const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const t = require("../lib/task-cost");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "task-cost-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

let seq = 0;
function writeTmp(lines, tail = "") {
  const f = path.join(tmp, `t${++seq}.jsonl`);
  fs.writeFileSync(f, lines.map((l) => JSON.stringify(l)).join("\n") + "\n" + tail);
  return f;
}

const scope = {
  number: 12,
  repoPath: "/r/app",
  worktreeBase: "/h/.ai-cockpit/worktrees/app-1a2b3c4d",
};
const meta = (o) => JSON.stringify(o);

test("branch of a session per provider", () => {
  assert.equal(
    t.branchOfSession({ provider: "codex", metadata: meta({ git: { branch: "task/12-x" } }) }),
    "task/12-x"
  );
  assert.equal(t.branchOfSession({ provider: "cursor", metadata: "{}" }), null);
  assert.equal(
    t.branchOfSession({ provider: "claude", metadata: "not json", transcript_path: null }),
    null
  );
  // imported Claude row keeps git_branch in metadata
  assert.equal(
    t.branchOfSession({
      provider: "claude",
      metadata: meta({ git_branch: "task/12-x" }),
      transcript_path: "/missing.jsonl",
    }),
    "task/12-x"
  );
});

test("claude branch comes from the transcript and the latest gitBranch wins", () => {
  const f = writeTmp([
    { type: "user", gitBranch: "main" },
    { type: "assistant", gitBranch: "task/12-x" },
    { type: "tool-use" }, // no gitBranch on this line
    { type: "user", gitBranch: "task/13-y" },
  ]);
  assert.equal(
    t.branchOfSession({ provider: "claude", metadata: null, transcript_path: f }),
    "task/13-y"
  );
});

test("claude transcript without gitBranch, or a half-written last line, does not throw", () => {
  const f = writeTmp([{ type: "user" }], '{"gitBranch":"task/12-x"');
  assert.equal(t.branchOfSession({ provider: "claude", metadata: null, transcript_path: f }), null);
});

test("claude branch reads only the transcript tail", () => {
  const f = writeTmp([
    { gitBranch: "task/12-old" },
    ...Array(4000).fill({ pad: "x".repeat(100) }),
    { gitBranch: "task/12-new" },
  ]);
  assert.equal(
    t.branchOfSession({ provider: "claude", metadata: null, transcript_path: f }),
    "task/12-new"
  );
});

test("branch name wins and number prefixes do not collide", () => {
  const claude = (b, cwd) => ({
    provider: "claude",
    cwd,
    metadata: meta({ git_branch: b }),
    transcript_path: null,
  });
  assert.equal(t.bindSession(claude("task/12-x", "/r/app"), scope), "branch");
  assert.equal(t.bindSession(claude("task/12", "/r/app"), scope), "branch");
  assert.equal(t.bindSession(claude("task/120-x", "/r/app"), scope), null);
  assert.equal(t.bindSession(claude("task/1-x", "/r/app"), scope), null);
});

test("same issue number in another repo is not bound", () => {
  const other = {
    provider: "claude",
    cwd: "/elsewhere/other",
    metadata: meta({ git_branch: "task/12-x" }),
  };
  assert.equal(t.bindSession(other, scope), null);
  // a sibling folder sharing the repo path as a string prefix is not inside it
  assert.equal(t.bindSession({ ...other, cwd: "/r/app-two" }, scope), null);
});

test("providers without a branch bind through the task worktree folder", () => {
  const wt = `${scope.worktreeBase}/12-fix-login`;
  assert.equal(
    t.bindSession({ provider: "cursor", cwd: `${wt}/server`, metadata: "{}" }, scope),
    "worktree"
  );
  assert.equal(
    t.bindSession(
      { provider: "gemini", cwd: `${scope.worktreeBase}/120-other`, metadata: "{}" },
      scope
    ),
    null
  );
  assert.equal(t.bindSession({ provider: "cursor", cwd: "/r/app", metadata: "{}" }, scope), null);
});

test("pr cost block shows total, breakdown and unknowns", () => {
  const md = t.prCostBlock({
    sessions: 2,
    cost_usd: 1.234,
    duration_ms: 5_400_000,
    by_provider: { claude: 1, cursor: 0.234 },
    by_model: { "claude-sonnet-5": 1 },
    by_source: { local: 1.234 },
    unpriced_models: ["mystery-model", "x`\ny|z"],
    bases: { branch: 1, worktree: 1 },
  });
  assert.match(md, /^## Kokpit özeti\n\nBu özet kokpitin oturum kayıtlarından üretilmiştir\./);
  assert.match(md, /\$1\.23/);
  assert.match(md, /1 sa 30 dk/);
  assert.match(md, /Sağlayıcı: claude \$1\.00, cursor \$0\.23/);
  assert.match(md, /Fiyatı bilinmeyen model: mystery-model, xyz/);
});

test("pr cost block strips Markdown breakers from model names", () => {
  const md = t.prCostBlock({
    sessions: 1,
    cost_usd: 0.5,
    duration_ms: 600_000,
    by_provider: { claude: 0.5 },
    by_model: { "evil`|\n## injected": 0.5 },
    by_source: {},
    unpriced_models: [],
  });
  assert.match(md, /- Model: evil## injected \$0\.50/);
  assert.doesNotMatch(md, /\n## injected/);
  assert.match(md, /10 dk/);
});

test("pr cost block for a task without sessions", () => {
  assert.match(t.prCostBlock({ sessions: 0, cost_usd: null }), /Oturum kaydı bulunamadı/);
  assert.match(t.prCostBlock(null), /Oturum kaydı bulunamadı/);
});
