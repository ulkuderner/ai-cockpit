/**
 * @file Tests for the routing HTTP API: GET/PUT /api/models/routing and GET /api/routing/outcomes (RBAC and scoping).
 * @author Caglar Ulkuderner
 */

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccam-routing-api-"));
process.env.CLAUDE_HOME = path.join(root, "claude");
process.env.DASHBOARD_CODEX_HOME = path.join(root, "codex");
process.env.DASHBOARD_DATA_DIR = path.join(root, "data");
process.env.DASHBOARD_DB_PATH = path.join(root, "test.db");
process.env.AI_COCKPIT_HOME = path.join(root, "home");
process.env.DASHBOARD_REMOTE_SYNC_MS = "0";
process.env.DASHBOARD_SKIP_HOOK_INSTALL = "1";
delete process.env.DASHBOARD_TOKEN;
delete process.env.DASHBOARD_TOKEN_FILE;
const { createApp, startServer } = require("../index");
const { db } = require("../db");
const users = require("../lib/users");
const auth = require("../lib/auth");
const R = require("../lib/routing");

let server, base, origin;
before(async () => {
  server = await startServer(createApp(), 0);
  origin = `http://127.0.0.1:${server.address().port}`;
  base = `${origin}/api`;
});
after(async () => {
  server.close();
  server.closeAllConnections();
  await once(server, "close");
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const cache = {};
const as = (role, allProjects = true) => {
  if (cache[role]) return cache[role];
  const u = users.createUser({ email: `${role}@example.test`, role, allProjects });
  return (cache[role] = {
    user: u,
    cookie: `cockpit_session=${auth.createSession(u.id).cookieValue}`,
  });
};
const call = (who, method, p, body) =>
  fetch(`${base}${p}`, {
    method,
    headers: { cookie: who.cookie, origin, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

test("GET /api/models/routing without config returns defaults and local.available", async () => {
  const admin = as("admin");
  const r = await call(admin, "GET", "/models/routing");
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.deepEqual(j.config, R.getConfig());
  assert.equal(j.config.max_handoffs, 3);
  assert.equal(typeof j.local.available, "boolean");
});

test("member PUT /api/models/routing 403", async () => {
  const member = as("member");
  assert.equal((await call(member, "PUT", "/models/routing", R.getConfig())).status, 403);
});

test("admin PUT invalid chain 400; valid 200 and persisted", async () => {
  const admin = as("admin");
  const cfg = R.getConfig();
  const r1 = await call(admin, "PUT", "/models/routing", { ...cfg, default_chain: ["bogus"] });
  assert.equal(r1.status, 400);
  assert.ok((await r1.json()).error.code);
  const r2 = await call(admin, "PUT", "/models/routing", { ...cfg, max_handoffs: 5 });
  assert.equal(r2.status, 200);
  const j = await (await call(admin, "GET", "/models/routing")).json();
  assert.equal(j.config.max_handoffs, 5);
});

test("viewer GET /api/routing/outcomes 200 scoped to visible projects", async () => {
  const viewer = as("viewer", false);
  users.setProjectAccess(viewer.user.id, ["demo/a"]);
  for (const [pk, link] of [
    ["demo/a", "claude:sonnet"],
    ["demo/b", "ollama:@local"],
  ])
    R.recordOutcome({ link, project_key: pk, outcome: "completed", duration_ms: 10 });
  const r = await call(viewer, "GET", "/routing/outcomes");
  assert.equal(r.status, 200);
  const { items } = await r.json();
  assert.deepEqual(
    items.map((i) => i.link),
    ["claude:sonnet"]
  );
  const admin = as("admin");
  const all = (await (await call(admin, "GET", "/routing/outcomes")).json()).items;
  assert.equal(all.length, 2);
});

test("non-admin (member, viewer) gets 403 on GET and PUT /api/models/routing", async () => {
  for (const role of ["member", "viewer"]) {
    const who = as(role);
    assert.equal((await call(who, "GET", "/models/routing")).status, 403, `${role} GET`);
    assert.equal(
      (await call(who, "PUT", "/models/routing", R.getConfig())).status,
      403,
      `${role} PUT`
    );
  }
});

test("non-GET to /api/routing/outcomes is 403", async () => {
  const admin = as("admin");
  for (const method of ["POST", "PUT", "DELETE"])
    assert.equal((await call(admin, method, "/routing/outcomes", {})).status, 403, method);
});

test("PUT max_handoffs out of range (0, 11) -> 400 with error shape", async () => {
  const admin = as("admin");
  for (const max_handoffs of [0, 11]) {
    const r = await call(admin, "PUT", "/models/routing", { ...R.getConfig(), max_handoffs });
    assert.equal(r.status, 400, String(max_handoffs));
    assert.ok((await r.json()).error.code);
  }
});
