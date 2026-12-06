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
