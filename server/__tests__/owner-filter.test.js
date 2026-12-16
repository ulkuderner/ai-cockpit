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
const { taskNumbersTouchedBy } = require("../lib/task-cost");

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

test("live run list: owner=me drops someone else's run in the same project", async () => {
  const spawner = require("../lib/run-spawner");
  const real = spawner.listRuns;
  spawner.listRuns = () => [
    { id: "p1-run", status: "running" },
    { id: "p1-run-other", status: "running" },
  ];
  try {
    const all = await getJson("/run", f.member);
    assert.deepEqual(all.items.map((r) => r.id).sort(), ["p1-run", "p1-run-other"]);
    const mine = await getJson("/run?owner=me", f.member);
    assert.deepEqual(
      mine.items.map((r) => r.id),
      ["p1-run"]
    );
    assert.equal(mine.activeCount, 1);
  } finally {
    spawner.listRuns = real;
  }
});

test("flow runs: owner=me keeps only my runs", async () => {
  const all = (await getJson("/flows", f.admin)).runs;
  const mine = (await getJson("/flows?owner=me", f.admin)).runs;
  assert.ok(mine.length > 0 && mine.length < all.length);
  assert.ok(mine.every((r) => r.owner_user_id === f.admin.id));
});

test("board: task numbers bound to my sessions, loaded in one query", () => {
  db.prepare(
    `INSERT INTO sessions (id, name, status, cwd, started_at, updated_at, owner_user_id)
     VALUES ('t7-s', 't7', 'completed', '/repo/wt/7-x', datetime('now'), datetime('now'), ?)`
  ).run(f.member.id);
  const scope = (number) => ({ number, repoPath: "/repo", worktreeBase: "/repo/wt" });
  const scopes = [scope(7), scope(8)];
  assert.deepEqual([...taskNumbersTouchedBy(db, scopes, f.member.id)], [7]);
  assert.equal(taskNumbersTouchedBy(db, scopes, f.admin.id).size, 0);
});

test("board: mineBoard keeps bound or assigned tasks and recomputes totals", () => {
  const { mineBoard } = require("../lib/community");
  const t = (number, state, assignees = []) => ({ number, state, assignees, ready: false });
  const board = {
    me: "x",
    tasks: [t(1, "open"), t(2, "taken", ["Ayse-Dev"]), t(3, "mine", ["other"]), t(4, "open")],
    progress: { done: 2, total: 6, ratio: 1 / 3 },
    totals: { open: 2, mine: 1, taken: 1, review: 0, ready: 0 },
  };
  const out = mineBoard(board, new Set([3]), "  ayse-dev ");
  assert.deepEqual(
    out.tasks.map((x) => x.number),
    [2, 3]
  );
  assert.equal(out.totals.taken, 1);
  assert.equal(out.totals.mine, 1);
  assert.equal(out.totals.open, 0);
  assert.equal(out.progress.total, 2);
  // no username, nothing bound: nothing is mine
  assert.deepEqual(mineBoard(board, new Set(), null).tasks, []);
  // finished list and progress.done follow the same rule
  const withDone = {
    ...board,
    done: [
      { number: 10, by: ["ayse-dev"] },
      { number: 3, by: [] },
      { number: 11, by: ["other"] },
    ],
  };
  const o2 = mineBoard(withDone, new Set([3]), "ayse-dev");
  assert.deepEqual(
    o2.done.map((d) => d.number),
    [10, 3]
  );
  assert.equal(o2.progress.done, 2);
  assert.equal(o2.progress.total, 4);
});

test("401 bodies carry machine-readable codes", async () => {
  const r = await fetch(`${base}/run`); // users exist -> multi-user, no cookie
  assert.equal(r.status, 401);
  assert.equal((await r.json()).code, "login_required");
  const sec = require("../lib/security");
  process.env.DASHBOARD_TOKEN = "t0k";
  let out;
  const res = { status: () => ({ json: (b) => (out = b) }) };
  sec.tokenGuard({ path: "/run", headers: {}, query: {} }, res, () => {});
  delete process.env.DASHBOARD_TOKEN;
  assert.equal(out.code, "dashboard_token_required");
});
