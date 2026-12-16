/**
 * @file Tests for authGuard/csrfGuard: single-user passthrough, cookie sessions, bearer, CSRF.
 */

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccam-auth-guard-"));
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

let server, base;
before(async () => {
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

const cookie = (c) => ({ cookie: `cockpit_session=${c}` });

test("single-user mode: no users, no token -> open", async () => {
  assert.equal(auth.isMultiUser(), false);
  assert.equal((await fetch(`${base}/sessions`)).status, 200);
  process.env.DASHBOARD_TOKEN = "tok-123";
  try {
    assert.equal((await fetch(`${base}/health`)).status, 200);
    assert.equal((await fetch(`${base}/sessions`)).status, 401);
  } finally {
    delete process.env.DASHBOARD_TOKEN;
  }
});

test("multi-user mode", async () => {
  const u = users.createUser({ email: "a@profelis.com.tr", role: "admin" });
  assert.equal(auth.isMultiUser(), true);

  assert.equal((await fetch(`${base}/health`)).status, 200);
  const anon = await fetch(`${base}/sessions`);
  assert.equal(anon.status, 401);
  assert.equal((await anon.json()).error.code, "EUNAUTHORIZED");

  const { cookieValue, expiresAt } = auth.createSession(u.id);
  assert.ok(expiresAt);
  const stored = db.prepare("SELECT id_hash FROM user_sessions").all();
  assert.equal(stored.length, 1);
  assert.notEqual(stored[0].id_hash, cookieValue);

  const ok = await fetch(`${base}/sessions`, { headers: cookie(cookieValue) });
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get("set-cookie") || "", /cockpit_session=.*HttpOnly.*SameSite=Lax/i);

  // CSRF: cookie + bad Origin -> 403; good Origin passes the guard; bearer is exempt
  const bad = await fetch(`${base}/sessions/x`, {
    method: "DELETE",
    headers: { ...cookie(cookieValue), origin: "https://evil.example" },
  });
  assert.equal(bad.status, 403);
  assert.equal((await bad.json()).error.code, "ECSRF");
  const badPost = await fetch(`${base}/sessions/x`, {
    method: "POST",
    headers: { ...cookie(cookieValue), origin: "https://evil.example" },
  });
  assert.equal(badPost.status, 403);
  assert.equal((await badPost.json()).error.code, "ECSRF");
  const good = await fetch(`${base}/sessions/x`, {
    method: "DELETE",
    headers: { ...cookie(cookieValue), origin: base.replace("/api", "") },
  });
  assert.notEqual(good.status, 403);
  assert.notEqual(good.status, 401);

  // bearer token
  process.env.DASHBOARD_TOKEN = "tok-123";
  try {
    const b = await fetch(`${base}/sessions`, { headers: { authorization: "Bearer tok-123" } });
    assert.equal(b.status, 200);
    const evil = await fetch(`${base}/sessions/x`, {
      method: "DELETE",
      headers: { authorization: "Bearer tok-123", origin: "https://evil.example" },
    });
    assert.notEqual(evil.status, 403);
  } finally {
    delete process.env.DASHBOARD_TOKEN;
  }

  // expired session is rejected and deleted
  db.prepare("UPDATE user_sessions SET expires_at = ?").run("2000-01-01T00:00:00.000Z");
  assert.equal((await fetch(`${base}/sessions`, { headers: cookie(cookieValue) })).status, 401);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM user_sessions").get().n, 0);

  // destroySession + inactive user
  users.createUser({ email: "b@profelis.com.tr", role: "member" });
  const s2 = auth.createSession(u.id);
  users.updateUser(u.id, { active: 0 });
  assert.equal((await fetch(`${base}/sessions`, { headers: cookie(s2.cookieValue) })).status, 401);
  users.updateUser(u.id, { active: 1 });
  const s3 = auth.createSession(u.id);
  auth.destroySession(s3.cookieValue);
  assert.equal((await fetch(`${base}/sessions`, { headers: cookie(s3.cookieValue) })).status, 401);
});

test("deactivating every user never reopens the server", async () => {
  db.prepare("DELETE FROM users").run();
  const u = users.createUser({ email: "solo@profelis.com.tr", role: "admin" });
  users.updateUser(u.id, { active: 0 });
  assert.equal(auth.isMultiUser(), true);
  assert.equal((await fetch(`${base}/sessions`)).status, 401);
});

test("websocket upgrade requires identity in multi-user mode", async () => {
  const { WebSocket } = require("ws");
  const u = users.createUser({ email: "ws@profelis.com.tr", role: "member" });
  const { cookieValue } = auth.createSession(u.id);
  const url = base.replace("http", "ws").replace("/api", "/ws");
  const open = (headers) =>
    new Promise((resolve) => {
      const ws = new WebSocket(url, { headers });
      ws.on("open", () => (ws.close(), resolve("open")));
      ws.on("unexpected-response", (_r, res) => resolve(res.statusCode));
      ws.on("error", () => {});
    });
  assert.equal(await open({}), 401);
  const origin = base.replace("/api", "");
  assert.equal(await open(cookie(cookieValue)), 403); // cookie upgrades need an allowed Origin
  assert.equal(await open({ ...cookie(cookieValue), origin }), "open");
});
