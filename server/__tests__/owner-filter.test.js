/**
 * @file ?owner=me on run history, flow runs and the community board's task filter.
 */
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccam-owner-filter-"));
process.env.CLAUDE_HOME = path.join(root, "claude");
process.env.DASHBOARD_CODEX_HOME = path.join(root, "codex");
process.env.DASHBOARD_DATA_DIR = path.join(root, "data");
process.env.DASHBOARD_DB_PATH = path.join(root, "test.db");
process.env.AI_COCKPIT_HOME = path.join(root, "cockpit");
process.env.DASHBOARD_REMOTE_SYNC_MS = "0";
process.env.HOME = path.join(root, "home");
fs.mkdirSync(path.join(root, "home", ".claude"), { recursive: true });
delete process.env.DASHBOARD_TOKEN;
delete process.env.DASHBOARD_TOKEN_FILE;
const { createApp, startServer } = require("../index");
const { db } = require("../db");
const auth = require("../lib/auth");
const { seedTwoProjects } = require("./helpers/two-projects");
const { taskTouchedBy } = require("../lib/task-cost");

let server, base, f;
before(async () => {
  f = seedTwoProjects(db);
  server = await startServer(createApp(), 0);
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(async () => {
  server.close();
  server.closeAllConnections();
  await once(server, "close");
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const getJson = async (p, u) =>
  (
    await fetch(`${base}${p}`, {
      headers: { cookie: `cockpit_session=${auth.createSession(u.id).cookieValue}` },
    })
  ).json();

test("run history: owner=me keeps only my runs, default keeps all visible", async () => {
  const all = await getJson("/run/history", f.admin);
  const mine = await getJson("/run/history?owner=me", f.admin);
  assert.deepEqual(mine.items.map((r) => r.id).sort(), ["p1-run-other", "p2-run"]);
  assert.ok(all.items.length > mine.items.length);
  const m = await getJson("/run/history?owner=me", f.member);
  assert.deepEqual(
    m.items.map((r) => r.id),
    ["p1-run"]
  );
});

test("live run list accepts owner=me", async () => {
  const r = await getJson("/run?owner=me", f.member);
  assert.deepEqual(r.items, []);
});

test("flow runs: owner=me keeps only my runs", async () => {
  const all = (await getJson("/flows", f.admin)).runs;
  const mine = (await getJson("/flows?owner=me", f.admin)).runs;
  assert.ok(mine.length > 0 && mine.length < all.length);
  assert.ok(mine.every((r) => r.owner_user_id === f.admin.id));
});

test("board: a task counts as mine only when a session of mine is bound to it", () => {
  db.prepare(
    `INSERT INTO sessions (id, name, status, cwd, started_at, updated_at, owner_user_id)
     VALUES ('t7-s', 't7', 'completed', '/repo/wt/7-x', datetime('now'), datetime('now'), ?)`
  ).run(f.member.id);
  const scope = (number) => ({ number, repoPath: "/repo", worktreeBase: "/repo/wt" });
  assert.equal(taskTouchedBy(db, scope(7), f.member.id), true);
  assert.equal(taskTouchedBy(db, scope(7), f.admin.id), false);
  assert.equal(taskTouchedBy(db, scope(8), f.member.id), false); // no bound session at all
});
