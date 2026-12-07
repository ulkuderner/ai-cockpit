/**
 * @file Tests for the task cost and complete-task HTTP routes: number validation, the empty cost shape, the 409 for an unmerged task, a preview that writes nothing, and an idempotent POST.
 * @author Caglar Ulkuderner
 */

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

// The cost route opens the dashboard database: point it at a throwaway one first.
const root = fs.mkdtempSync(path.join(os.tmpdir(), "community-complete-route-"));
process.env.CLAUDE_HOME = path.join(root, "claude");
process.env.DASHBOARD_DATA_DIR = path.join(root, "data");
process.env.DASHBOARD_DB_PATH = path.join(root, "dashboard.db");
process.env.DASHBOARD_LIVENESS_PROBE = "0";

const express = require("express");
const c = require("../lib/community");
const router = require("../routes/community");

const PLAN = "# Plan\n\n### Task 1: İlk\n- [ ] a\n- [ ] b\n";
const git = (cwd, args) => c._git(cwd, args);
let prevHome;
let prevUserHome;
let repo;
let cfg;
let server;
let base;

before(async () => {
  prevHome = process.env.AI_COCKPIT_HOME;
  prevUserHome = process.env.HOME;
  process.env.AI_COCKPIT_HOME = path.join(root, "home");
  process.env.HOME = path.join(root, "userhome");
  fs.mkdirSync(process.env.HOME, { recursive: true });
  repo = path.join(root, "repo");
  fs.mkdirSync(repo);
  await git(repo, ["init", "-q", "-b", "main"]);
  await git(repo, ["config", "user.name", "Kokpit Test"]);
  await git(repo, ["config", "user.email", "test@ai-cockpit.example"]);
  fs.writeFileSync(path.join(repo, "plan.md"), PLAN);
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-qm", "c1"]);
  cfg = { provider: "local", localPath: repo, planFile: "plan.md" };
  c.writeConfig(cfg);
  server = express().use(express.json()).use(router).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.close();
  if (prevHome === undefined) delete process.env.AI_COCKPIT_HOME;
  else process.env.AI_COCKPIT_HOME = prevHome;
  process.env.HOME = prevUserHome;
  try {
    require("../db").db.close();
  } catch {
    // never opened
  }
  fs.rmSync(root, { recursive: true, force: true });
});

const call = async (method, url) => {
  const res = await fetch(`${base}${url}`, {
    method,
    headers: { "content-type": "application/json" },
    body: method === "GET" ? undefined : "{}",
  });
  return { status: res.status, body: await res.json() };
};
const plan = () => fs.readFileSync(path.join(repo, "plan.md"), "utf8");

test("cost: a task with no sessions reads as zero, a bad number is 400", async () => {
  const res = await call("GET", "/tasks/1/cost");
  assert.equal(res.status, 200);
  assert.equal(res.body.sessions, 0);
  assert.equal(res.body.cost_usd, null);
  assert.deepEqual(res.body.bases, { branch: 0, worktree: 0 });
  assert.equal((await call("GET", "/tasks/x/cost")).status, 400);
});

test("complete: 409 for an unmerged task and nothing is written", async () => {
  assert.equal((await call("GET", "/tasks/1/complete")).status, 409);
  assert.equal((await call("POST", "/tasks/1/complete")).status, 409);
  assert.equal((await call("POST", "/tasks/x/complete")).status, 400);
  assert.equal(plan(), PLAN);
});

test("complete: preview writes nothing, POST ticks and commits once, a repeat changes nothing", async () => {
  c.writeConfig({ ...cfg, claims: { 1: { status: "done" } } });
  const preview = await call("GET", "/tasks/1/complete");
  assert.equal(preview.status, 200);
  assert.equal(preview.body.boxes, 2);
  assert.equal(plan(), PLAN);

  const done = await call("POST", "/tasks/1/complete");
  assert.equal(done.status, 200);
  assert.deepEqual(done.body, { ticked: 2, ledger: true, committed: true });
  assert.equal((plan().match(/\[x\]/g) || []).length, 2);

  const again = await call("POST", "/tasks/1/complete");
  assert.deepEqual(again.body, { ticked: 0, ledger: false, committed: false });
});
