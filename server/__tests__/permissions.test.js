/**
 * @file Tests for roles, the route-permission table and the deny-by-default middleware.
 */

const { test, before, after } = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccam-permissions-"));
process.env.CLAUDE_HOME = path.join(root, "claude");
process.env.DASHBOARD_CODEX_HOME = path.join(root, "codex");
process.env.DASHBOARD_DATA_DIR = path.join(root, "data");
process.env.DASHBOARD_DB_PATH = path.join(root, "test.db");
process.env.DASHBOARD_REMOTE_SYNC_MS = "0";
delete process.env.DASHBOARD_TOKEN;
delete process.env.DASHBOARD_TOKEN_FILE;
const { createApp, startServer } = require("../index");
const { db } = require("../db");
const users = require("../lib/users");
const auth = require("../lib/auth");
const { ROLE_PERMISSIONS, ROUTE_TABLE, can, listAppRoutes } = require("../lib/permissions");

let server, base, app;
before(async () => {
  app = createApp();
  server = await startServer(app, 0);
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(async () => {
  server.close();
  server.closeAllConnections();
  await once(server, "close");
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const concrete = (p) => p.replace(/:\w+\([^)]*\)/g, "1").replace(/:\w+/g, "x");
const match = (method, p) =>
  ROUTE_TABLE.find((r) => (r.method === "*" || r.method === method) && r.pattern.test(p));

test("listAppRoutes walks mounted routers", () => {
  const routes = listAppRoutes(app);
  assert.ok(routes.some((r) => r.method === "GET" && r.path === "/api/sessions/"));
  assert.ok(routes.some((r) => r.method === "POST" && r.path === "/api/run/"));
});

test("every app route is mapped in ROUTE_TABLE", () => {
  const unmatched = listAppRoutes(app)
    .filter((r) => r.path.startsWith("/api/"))
    .filter((r) => !match(r.method, concrete(r.path)))
    .map((r) => `${r.method} ${r.path}`);
  assert.deepEqual(unmatched, []);
});

test("role matrix", () => {
  assert.ok(!can({ role: "member" }, "onay:ver"));
  assert.ok(can({ role: "member" }, "onay:kendi"));
  assert.ok(can({ role: "lead" }, "onay:ver"));
  assert.ok(!can({ role: "lead" }, "ayar:yaz"));
  assert.ok(can({ role: "admin" }, "kullanici:yonet"));
  assert.deepEqual(ROLE_PERMISSIONS.viewer, ["veri:oku"]);
  assert.ok(!can({ role: "nope" }, "veri:oku"));
});

test("single-user mode: unmapped route is 403, mapped passes", async () => {
  assert.equal(auth.isMultiUser(), false);
  assert.equal((await fetch(`${base}/sessions`)).status, 200);
  const r = await fetch(`${base}/no-such-router`);
  assert.equal(r.status, 403);
  assert.equal((await r.json()).error.code, "ENOROUTEPERM");
});

test("multi-user: role enforcement", async () => {
  const as = (role) => {
    const u = users.createUser({ email: `${role}@profelis.com.tr`, role });
    return { cookie: `cockpit_session=${auth.createSession(u.id).cookieValue}` };
  };
  const origin = base.replace("/api", "");
  const call = (h, method, p) =>
    fetch(`${base}${p}`, {
      method,
      headers: { ...h, origin, "content-type": "application/json" },
      body: method === "GET" ? undefined : "{}",
    });
  const viewer = as("viewer"),
    member = as("member"),
    lead = as("lead"),
    admin = as("admin");

  let r = await call(viewer, "POST", "/run");
  assert.equal(r.status, 403);
  assert.equal((await r.json()).error.code, "EFORBIDDEN");
  assert.equal((await call(viewer, "GET", "/sessions")).status, 200);
  assert.equal((await call(member, "PUT", "/settings/claude-home")).status, 403);
  assert.equal((await call(member, "GET", "/settings/info")).status, 403);
  assert.notEqual((await call(lead, "POST", "/run")).status, 403);
  assert.notEqual((await call(member, "POST", "/flows/x/gate")).status, 403);
  assert.equal((await call(lead, "GET", "/users")).status, 403);
  assert.notEqual((await call(admin, "GET", "/users")).status, 403);
  assert.equal((await call(admin, "GET", "/nope")).status, 403);
  assert.equal((await call({}, "GET", "/health")).status, 200);

  assert.notEqual((await call(member, "GET", "/pricing/cost")).status, 403);
  assert.notEqual((await call(viewer, "GET", "/alerts/")).status, 403);
  assert.equal((await call(member, "GET", "/alerts/rules")).status, 403);
  assert.equal((await call(viewer, "POST", "/alerts/x/ack")).status, 403);
  assert.equal((await call(viewer, "POST", "/alerts/ack-all")).status, 403);
  assert.notEqual((await call(member, "POST", "/alerts/ack-all")).status, 403);
  assert.equal((await call(member, "PUT", "/community/config")).status, 403);
  assert.equal((await call(member, "PUT", "/plan/config")).status, 403);
  assert.equal((await call(member, "GET", "/community/config")).status, 403);
  assert.equal((await call(viewer, "GET", "/community/dirs")).status, 403);
  assert.equal((await call(viewer, "POST", "/community/tasks/1/review/decision")).status, 403);
  // The route maps to onay:kendi, but a review has no owner: the handler lets only admin/lead decide.
  const review = await call(member, "POST", "/community/tasks/1/review/decision");
  assert.equal(review.status, 403);
  assert.equal(typeof (await review.json()).error, "string"); // handler message, not EFORBIDDEN
  assert.notEqual((await call(lead, "POST", "/community/tasks/1/review/decision")).status, 403);
  assert.equal((await call(member, "GET", "/headroom/config")).status, 403);
  assert.notEqual((await call(member, "GET", "/headroom/savings")).status, 403);
  assert.equal((await call(member, "PUT", "/community/CONFIG")).status, 403);
  assert.equal((await call(member, "PUT", "/Plan/Config")).status, 403);
  assert.equal((await call(viewer, "GET", "/Community/Dirs")).status, 403);
  assert.equal((await call(member, "GET", "/HEADROOM/config")).status, 403);
  assert.equal((await call(member, "GET", "/Settings/info")).status, 403);
  assert.throws(() => ROLE_PERMISSIONS.viewer.push("x"));
});
