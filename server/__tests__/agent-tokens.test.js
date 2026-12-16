/**
 * @file Per-user agent tokens, record ownership stamping, hook guard in multi-user mode,
 * and the /api/users + /api/me routes.
 */

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccam-agent-tokens-"));
process.env.CLAUDE_HOME = path.join(root, "claude");
process.env.DASHBOARD_CODEX_HOME = path.join(root, "codex");
process.env.DASHBOARD_DATA_DIR = path.join(root, "data");
process.env.DASHBOARD_DB_PATH = path.join(root, "test.db");
process.env.AI_COCKPIT_HOME = path.join(root, "cockpit");
process.env.COCKPIT_LOCAL_OWNER_EMAIL = "local@profelis.com.tr";
process.env.DASHBOARD_REMOTE_SYNC_MS = "0";
delete process.env.DASHBOARD_TOKEN;
delete process.env.DASHBOARD_TOKEN_FILE;
delete process.env.DASHBOARD_HOOK_TOKEN;
delete process.env.DASHBOARD_HOOK_TOKEN_FILE;
delete process.env.REMOTE_PUSH_TOKEN;
delete process.env.REMOTE_PUSH_TOKEN_FILE;
const { createApp, startServer } = require("../index");
const { db } = require("../db");
const users = require("../lib/users");
const auth = require("../lib/auth");

let server, base, admin, member, local;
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

const asUser = (u) => ({ cookie: `cockpit_session=${auth.createSession(u.id).cookieValue}` });
const json = (h = {}) => ({ "content-type": "application/json", ...h });
const REMOTE_IP = { "x-forwarded-for": "203.0.113.9" };
const hook = (sid, extra = {}, headers = {}) =>
  fetch(`${base}/hooks/event`, {
    method: "POST",
    headers: json(headers),
    body: JSON.stringify({
      hook_type: "SessionStart",
      data: { session_id: sid, cwd: root, ...extra },
    }),
  });
const row = (sid) => db.prepare("SELECT * FROM sessions WHERE id = ?").get(sid);

async function mintToken(u, label = "laptop") {
  const r = await fetch(`${base}/me/tokens`, {
    method: "POST",
    headers: json(asUser(u)),
    body: JSON.stringify({ label }),
  });
  assert.equal(r.status, 201);
  return r.json();
}

test("setup: single-user hooks still open", async () => {
  assert.equal(auth.isMultiUser(), false);
  assert.equal((await hook("single-1", {}, REMOTE_IP)).status, 200);
  assert.equal(row("single-1").owner_user_id, null);
  admin = users.createUser({ email: "admin@profelis.com.tr", role: "admin" });
  member = users.createUser({ email: "m@profelis.com.tr", role: "member" });
  local = users.createUser({ email: "local@profelis.com.tr", role: "member" });
  assert.equal(auth.isMultiUser(), true);
});

test("agent token: owner and project_key stamped from the hook", async () => {
  const { id, token } = await mintToken(member);
  assert.ok(token && id);
  const stored = db.prepare("SELECT token_hash FROM agent_tokens WHERE id = ?").get(id);
  assert.notEqual(stored.token_hash, token);
  const r = await hook(
    "tok-1",
    { repo_remote_url: "git@github.com:a/b.git" },
    { ...REMOTE_IP, "x-ccam-hook-token": token }
  );
  assert.equal(r.status, 200);
  assert.equal(row("tok-1").owner_user_id, member.id);
  assert.equal(row("tok-1").project_key, "github.com/a/b");
  assert.ok(db.prepare("SELECT last_used_at FROM agent_tokens WHERE id = ?").get(id).last_used_at);
  // owner never changes once set
  await hook("tok-1", {}, { ...REMOTE_IP, "x-ccam-hook-token": (await mintToken(admin)).token });
  assert.equal(row("tok-1").owner_user_id, member.id);
});

test("no token from a non-loopback client -> 401; revoked token -> 401", async () => {
  assert.equal((await hook("anon-1", {}, REMOTE_IP)).status, 401);
  assert.equal(row("anon-1"), undefined);
  assert.equal(
    (await hook("anon-2", {}, { ...REMOTE_IP, "x-ccam-hook-token": "nope" })).status,
    401
  );
  const { id, token } = await mintToken(member, "old");
  const del = await fetch(`${base}/me/tokens/${id}`, { method: "DELETE", headers: asUser(member) });
  assert.equal(del.status, 200);
  assert.equal(
    (await hook("anon-3", {}, { ...REMOTE_IP, "x-ccam-hook-token": token })).status,
    401
  );
});

test("loopback without token -> accepted, owner = localOwnerEmail user", async () => {
  assert.equal((await hook("loop-1")).status, 200);
  assert.equal(row("loop-1").owner_user_id, local.id);
  assert.match(row("loop-1").project_key, /^yerel:/);
});

test("remote-push route accepts an agent token (guard passes), rejects none", async () => {
  const { token } = await mintToken(member);
  const post = (h) =>
    fetch(`${base}/hooks/ingest-transcript`, { method: "POST", headers: json(h), body: "{}" });
  assert.equal((await post({ ...REMOTE_IP })).status, 503);
  assert.notEqual((await post({ ...REMOTE_IP, authorization: `Bearer ${token}` })).status, 401);
  assert.notEqual((await post({ ...REMOTE_IP, authorization: `Bearer ${token}` })).status, 503);
});

test("deleting someone else's token -> 404", async () => {
  const { id } = await mintToken(member);
  const r = await fetch(`${base}/me/tokens/${id}`, { method: "DELETE", headers: asUser(admin) });
  assert.equal(r.status, 404);
  const list = await (await fetch(`${base}/me/tokens`, { headers: asUser(member) })).json();
  assert.ok(list.tokens.find((t) => t.id === id && !t.revoked_at));
});

test("PATCH /api/users/:id: member 403, admin sets projects", async () => {
  const body = JSON.stringify({ projects: ["github.com/a/b"], all_projects: 0 });
  const denied = await fetch(`${base}/users/${member.id}`, {
    method: "PATCH",
    headers: json(asUser(member)),
    body,
  });
  assert.equal(denied.status, 403);
  const ok = await fetch(`${base}/users/${member.id}`, {
    method: "PATCH",
    headers: json(asUser(admin)),
    body,
  });
  assert.equal(ok.status, 200);
  assert.deepEqual(users.getProjectAccess(member.id), ["github.com/a/b"]);
  assert.equal(users.getUser(member.id).all_projects, 0);
  const keys = await (await fetch(`${base}/users/projects`, { headers: asUser(admin) })).json();
  assert.ok(keys.projects.includes("github.com/a/b"));
});

test("last active admin cannot be demoted or deactivated (409)", async () => {
  for (const body of [{ role: "member" }, { active: false }]) {
    const r = await fetch(`${base}/users/${admin.id}`, {
      method: "PATCH",
      headers: json(asUser(admin)),
      body: JSON.stringify(body),
    });
    assert.equal(r.status, 409);
  }
  const second = users.createUser({ email: "a2@profelis.com.tr", role: "admin" });
  const r = await fetch(`${base}/users/${admin.id}`, {
    method: "PATCH",
    headers: json(asUser(second)),
    body: JSON.stringify({ role: "lead" }),
  });
  assert.equal(r.status, 200);
});

test("PATCH /api/me updates name and git_username", async () => {
  const r = await fetch(`${base}/me`, {
    method: "PATCH",
    headers: json(asUser(member)),
    body: JSON.stringify({ name: "Mem", git_username: "mem" }),
  });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).user.git_username, "mem");
});

test("remote source sessions: owner = source user, machine = source label", () => {
  db.prepare(
    "INSERT INTO remote_sources (id, label, host, user_id) VALUES ('s1','buildbox','h',?)"
  ).run(member.id);
  db.prepare("INSERT INTO sessions (id, name, status, cwd) VALUES ('rs-1','x','active',?)").run(
    root
  );
  users.stampSession("rs-1", { sourceId: "s1", cwd: root });
  assert.equal(row("rs-1").owner_user_id, member.id);
  assert.match(row("rs-1").project_key, /^yerel:buildbox:/);
});
