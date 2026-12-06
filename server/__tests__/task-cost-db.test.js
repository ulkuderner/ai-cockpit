/**
 * @file Tests for task cost sums over a temporary dashboard database: only bound sessions count, unknown stays null, unpriced models are listed.
 * @author Caglar Ulkuderner
 */

const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

// Module-level paths are read at require time: set the environment first.
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), `task-cost-db-${process.pid}-`));
process.env.CLAUDE_HOME = path.join(TMP_ROOT, "claude");
process.env.DASHBOARD_DATA_DIR = path.join(TMP_ROOT, "data");
process.env.DASHBOARD_DB_PATH = path.join(TMP_ROOT, "dashboard.db");
process.env.DASHBOARD_LIVENESS_PROBE = "0";

const { db } = require("../db");
const { taskCost, taskCosts, mergedDuration, _resetCache } = require("../lib/task-cost");

after(() => {
  db.close();
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
});

const repoPath = path.join(TMP_ROOT, "repo");
const worktreeBase = path.join(TMP_ROOT, "home", "worktrees", "repo-1a2b3c4d");
const scope = (number) => ({ number, repoPath, worktreeBase });

db.prepare(
  "INSERT OR REPLACE INTO cursor_model_pricing (model_pattern, display_name, input_per_mtok, cache_write_per_mtok, cache_read_per_mtok, output_per_mtok) VALUES ('test-cursor%', 'Test Cursor', 1, 1, 1, 1)"
).run();

function session(id, { provider, cwd, model, branch, start, end }) {
  db.prepare(
    "INSERT INTO sessions (id, name, status, cwd, model, metadata, provider, started_at, ended_at) VALUES (?, ?, 'completed', ?, ?, ?, ?, ?, ?)"
  ).run(
    id,
    id,
    cwd,
    model,
    JSON.stringify(branch ? { git: { branch } } : {}),
    provider,
    start,
    end
  );
  db.prepare(
    "INSERT INTO token_usage (session_id, model, input_tokens, output_tokens) VALUES (?, ?, 1000000, 100000)"
  ).run(id, model);
}

// task 12: a codex session on its branch, a cursor session in its worktree; task 13 and 14 elsewhere
session("s-a", {
  provider: "codex",
  cwd: repoPath,
  model: "gpt-5.5",
  branch: "task/12-x",
  start: "2026-12-01T10:00:00.000Z",
  end: "2026-12-01T10:10:00.000Z",
});
session("s-b", {
  provider: "cursor",
  cwd: path.join(worktreeBase, "12-x", "server"),
  model: "test-cursor-1",
  start: "2026-12-01T10:05:00.000Z",
  end: "2026-12-01T10:20:00.000Z",
});
session("s-c", {
  provider: "codex",
  cwd: repoPath,
  model: "gpt-5.5",
  branch: "task/13-y",
  start: "2026-12-01T11:00:00.000Z",
  end: "2026-12-01T11:10:00.000Z",
});
session("s-d", {
  provider: "cursor",
  cwd: path.join(worktreeBase, "14-z"),
  model: "mystery-model",
  start: "2026-12-01T12:00:00.000Z",
  end: "2026-12-01T12:10:00.000Z",
});

test("task cost sums sessions of the task only", () => {
  const r = taskCost(db, scope(12));
  assert.equal(r.sessions, 2);
  assert.equal(r.bases.branch, 1);
  assert.equal(r.bases.worktree, 1);
  assert.ok(r.cost_usd > 0);
  const sum = Object.values(r.by_provider).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - r.cost_usd) < 0.0001);
  assert.deepEqual(Object.keys(r.by_source), ["local"]);
  assert.equal(r.duration_ms, 20 * 60_000); // 10:00 to 10:20, overlap counted once
});

test("no sessions means unknown, not zero", () => {
  assert.equal(taskCost(db, scope(99)).cost_usd, null);
});

test("an unpriced model is listed and does not add cost", () => {
  const r = taskCost(db, scope(14));
  assert.equal(r.cost_usd, 0);
  assert.deepEqual(r.unpriced_models, ["mystery-model"]);
});

test("overlapping sessions count their wall time once", () => {
  assert.equal(
    mergedDuration([
      [0, 10_000],
      [5_000, 20_000],
    ]),
    20_000
  );
});

test("taskCosts keys by issue number and caches", () => {
  _resetCache();
  const m = taskCosts(db, [scope(12), scope(13)]);
  assert.equal(m.get(12).sessions, 2);
  assert.equal(m.get(13).sessions, 1);
  db.prepare("DELETE FROM token_usage").run();
  assert.equal(taskCosts(db, [scope(12)]).get(12).cost_usd, m.get(12).cost_usd);
});
