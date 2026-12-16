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
process.env.DASHBOARD_ALLOWED_HOSTS = "kokpit.profelis.com.tr";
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

test("agent token cannot write to another user's session (403, nothing written)", async () => {
  const other = { ...REMOTE_IP, "x-ccam-hook-token": (await mintToken(admin)).token };
  const events = () =>
    db.prepare("SELECT COUNT(*) n FROM events WHERE session_id = 'tok-1'").get().n;
  const before = events();
  const r = await fetch(`${base}/hooks/event`, {
    method: "POST",
    headers: json(other),
    body: JSON.stringify({ hook_type: "Stop", data: { session_id: "tok-1", cwd: root } }),
  });
  assert.equal(r.status, 403);
  assert.equal(events(), before);
  const bearer = { ...REMOTE_IP, authorization: `Bearer ${other["x-ccam-hook-token"]}` };
  const batch = await fetch(`${base}/hooks/ingest-batch`, {
    method: "POST",
    headers: json(bearer),
    body: JSON.stringify({ session_id: "tok-1", provider: "claude" }),
  });
  assert.equal(batch.status, 403);
  // the owner's own token still writes
  const own = { ...REMOTE_IP, "x-ccam-hook-token": (await mintToken(member)).token };
  assert.equal((await hook("tok-1", {}, own)).status, 200);
});

test("agent token cannot adopt an existing ownerless session (403, nothing written)", async () => {
  db.prepare("INSERT INTO sessions (id, name, status, cwd) VALUES ('orphan-1','o','active',?)").run(
    root
  );
  const { token } = await mintToken(member);
  const r = await hook("orphan-1", {}, { ...REMOTE_IP, "x-ccam-hook-token": token });
  assert.equal(r.status, 403);
  assert.equal(row("orphan-1").owner_user_id, null);
  assert.equal(
    db.prepare("SELECT COUNT(*) n FROM events WHERE session_id = 'orphan-1'").get().n,
    0
  );
  // a new id is still created and stamped to the token owner
  assert.equal(
    (await hook("orphan-new", {}, { ...REMOTE_IP, "x-ccam-hook-token": token })).status,
    200
  );
  assert.equal(row("orphan-new").owner_user_id, member.id);
});

test("non-string session_id on /event -> 400, not 500", async () => {
  const { token } = await mintToken(member);
  for (const headers of [{ ...REMOTE_IP, "x-ccam-hook-token": token }, {}]) {
    const r = await fetch(`${base}/hooks/event`, {
      method: "POST",
      headers: json(headers),
      body: JSON.stringify({ hook_type: "Stop", data: { session_id: { x: 1 } } }),
    });
    assert.equal(r.status, 400);
  }
});

test("codex transcript-only update for another user's session -> 403, nothing written", async () => {
  const id = "019a0000-0000-7000-8000-0000000000b1";
  db.prepare(
    "INSERT INTO sessions (id, name, status, cwd, owner_user_id) VALUES (?, 'b', 'active', ?, ?)"
  ).run(id, root, admin.id);
  const events = () => db.prepare("SELECT COUNT(*) n FROM events WHERE session_id = ?").get(id).n;
  const before = events();
  const { token } = await mintToken(member);
  const codex = (transcript_path) =>
    fetch(`${base}/hooks/codex`, {
      method: "POST",
      headers: json({ ...REMOTE_IP, "x-ccam-hook-token": token }),
      body: JSON.stringify({ hook_type: "Stop", data: { transcript_path } }),
    });
  // id taken from the rollout's file name
  const byName = path.join(root, `rollout-2026-12-16T10-00-00-${id}.jsonl`);
  assert.equal((await codex(byName)).status, 403);
  // id taken from the rollout's session_meta line (file name carries none)
  const byMeta = path.join(root, "rollout-renamed.jsonl");
  fs.writeFileSync(
    byMeta,
    JSON.stringify({ type: "session_meta", payload: { id, cwd: root } }) + "\n"
  );
  assert.equal((await codex(byMeta)).status, 403);
  // a payload id naming the caller's own session does not cover a foreign rollout
  const mixed = await fetch(`${base}/hooks/codex`, {
    method: "POST",
    headers: json({ ...REMOTE_IP, "x-ccam-hook-token": token }),
    body: JSON.stringify({
      hook_type: "Stop",
      data: { thread_id: "tok-1", transcript_path: byName },
    }),
  });
  assert.equal(mixed.status, 403);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(events(), before);
  assert.equal(row(id).owner_user_id, admin.id);
});

test("codex: ingest state naming a foreign session -> 403, nothing written", async () => {
  const id = "019a0000-0000-7000-8000-0000000000c2";
  db.prepare(
    "INSERT INTO sessions (id, name, status, cwd, owner_user_id) VALUES (?, 'c', 'active', ?, ?)"
  ).run(id, root, admin.id);
  // no id in the file name, and the file does not exist (no session_meta to read)
  const p = path.join(root, "rollout-state-only.jsonl");
  db.prepare("INSERT INTO codex_ingest_state (transcript_path, session_id) VALUES (?, ?)").run(
    p,
    id
  );
  const events = () => db.prepare("SELECT COUNT(*) n FROM events WHERE session_id = ?").get(id).n;
  const before = events();
  const { token } = await mintToken(member);
  const r = await fetch(`${base}/hooks/codex`, {
    method: "POST",
    headers: json({ ...REMOTE_IP, "x-ccam-hook-token": token }),
    body: JSON.stringify({ hook_type: "Stop", data: { transcript_path: p } }),
  });
  assert.equal(r.status, 403);
  await new Promise((res) => setTimeout(res, 50));
  assert.equal(events(), before);
  assert.equal(row(id).owner_user_id, admin.id);
});

test("agent session without a git remote gets a machine-named local key", async () => {
  const { token } = await mintToken(member, "laptop");
  const cwd = "/agent-only/path/repo";
  const r = await hook("tok-nokey", { cwd }, { ...REMOTE_IP, "x-ccam-hook-token": token });
  assert.equal(r.status, 200);
  assert.equal(row("tok-nokey").project_key, `yerel:m@profelis.com.tr/laptop:${cwd}`);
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
  // the agent-token request is attributed to its owner when it creates a session
  const b = await fetch(`${base}/hooks/ingest-batch`, {
    method: "POST",
    headers: json({ ...REMOTE_IP, authorization: `Bearer ${token}` }),
    body: JSON.stringify({ session_id: "push-1", provider: "claude" }),
  });
  assert.equal(b.status, 200);
  assert.equal(row("push-1").owner_user_id, member.id);
});

test("ingest-batch with an agent token stamps owner and project_key", async () => {
  const { token } = await mintToken(member);
  const r = await fetch(`${base}/hooks/ingest-batch`, {
    method: "POST",
    headers: json({ ...REMOTE_IP, authorization: `Bearer ${token}` }),
    body: JSON.stringify({
      session_id: "batch-1",
      provider: "claude",
      cwd: root,
      repo_remote_url: "https://github.com/a/b.git",
    }),
  });
  assert.equal(r.status, 200);
  assert.equal(row("batch-1").owner_user_id, member.id);
  assert.equal(row("batch-1").project_key, "github.com/a/b");
});

test("a deactivated user's agent token is rejected", async () => {
  const u = users.createUser({ email: "gone@profelis.com.tr", role: "member" });
  const { token } = await mintToken(u);
  assert.equal((await hook("act-1", {}, { ...REMOTE_IP, "x-ccam-hook-token": token })).status, 200);
  users.updateUser(u.id, { active: false });
  assert.equal((await hook("act-2", {}, { ...REMOTE_IP, "x-ccam-hook-token": token })).status, 401);
});

// fetch cannot override Host; http.request can.
const rawHook = (sid, headers) =>
  new Promise((resolve, reject) => {
    const body = JSON.stringify({
      hook_type: "SessionStart",
      data: { session_id: sid, cwd: root },
    });
    const req = require("node:http").request(
      `${base}/hooks/event`,
      { method: "POST", headers: json(headers) },
      (res) => (res.resume(), resolve(res.statusCode))
    );
    req.on("error", reject).end(body);
  });

test("multi-user: loopback socket behind a proxy still needs a token", async () => {
  assert.equal((await hook("px-1", {}, { "x-forwarded-proto": "https" })).status, 401);
  assert.equal((await hook("px-2", {}, { "x-real-ip": "127.0.0.1" })).status, 401);
  assert.equal((await hook("px-3", {}, { forwarded: "for=203.0.113.9" })).status, 401);
  const { token } = await mintToken(admin);
  assert.equal(await rawHook("px-4", { host: "kokpit.profelis.com.tr" }), 401);
  assert.equal(
    await rawHook("px-5", { host: "kokpit.profelis.com.tr", "x-ccam-hook-token": token }),
    200
  );
  assert.equal((await hook("px-6")).status, 200);
});

test("a token in ?token= is not accepted on hooks", async () => {
  const { token } = await mintToken(member);
  const r = await fetch(`${base}/hooks/event?token=${token}`, {
    method: "POST",
    headers: json(REMOTE_IP),
    body: JSON.stringify({ hook_type: "SessionStart", data: { session_id: "q-1" } }),
  });
  assert.equal(r.status, 401);
});

test("session of a cockpit run belongs to the run's owner, both orders", () => {
  const run = (id, sid) =>
    db
      .prepare(
        "INSERT INTO dashboard_runs (id, session_id, provider, mode, cwd, status, started_at) VALUES (?,?,?,?,?,?,?)"
      )
      .run(id, sid, "claude", "headless", root, "running", new Date().toISOString());
  // session first (local owner), link afterwards via patchRun
  db.prepare("INSERT INTO sessions (id, name, status, cwd) VALUES ('run-s1','x','active',?)").run(
    root
  );
  users.stampSession("run-s1", { cwd: root });
  assert.equal(row("run-s1").owner_user_id, local.id);
  run("run-1", null);
  users.stampRun("dashboard_runs", "run-1", { ownerUserId: member.id, cwd: root });
  require("../lib/dashboard-runs").patchRun({ id: "run-1", sessionId: "run-s1" });
  assert.equal(row("run-s1").owner_user_id, member.id);
  // link first, session created afterwards by the loopback hook
  run("run-2", "run-s2");
  users.stampRun("dashboard_runs", "run-2", { ownerUserId: member.id, cwd: root });
  db.prepare("INSERT INTO sessions (id, name, status, cwd) VALUES ('run-s2','x','active',?)").run(
    root
  );
  users.stampSession("run-s2", { cwd: root });
  assert.equal(row("run-s2").owner_user_id, member.id);
  // an explicitly different owner is never taken over
  db.prepare(
    "INSERT INTO sessions (id, name, status, cwd, owner_user_id) VALUES ('run-s3','x','active',?,?)"
  ).run(root, admin.id);
  run("run-3", "run-s3");
  users.stampRun("dashboard_runs", "run-3", { ownerUserId: member.id, cwd: root });
  users.adoptRunOwner("run-s3");
  assert.equal(row("run-s3").owner_user_id, admin.id);
  // re-recording a run keeps owner and project_key
  require("../lib/dashboard-runs").recordRun({ id: "run-1", mode: "headless", cwd: root });
  assert.equal(
    db.prepare("SELECT owner_user_id FROM dashboard_runs WHERE id='run-1'").get().owner_user_id,
    member.id
  );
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

test("remote source user_id: set, clear, unknown user rejected", async () => {
  const admin = users.createUser({ email: "a3@profelis.com.tr", role: "admin" });
  const patch = (body) =>
    fetch(`${base}/remote-sources/s1`, {
      method: "PATCH",
      headers: json(asUser(admin)),
      body: JSON.stringify(body),
    });
  assert.equal((await patch({ user_id: "nope" })).status, 400);
  const ok = await patch({ user_id: admin.id });
  assert.equal((await ok.json()).source.user_id, admin.id);
  assert.equal((await (await patch({ user_id: null })).json()).source.user_id, null);
});

test("GET /api/me/server-info returns the TLS certificate fingerprint or null", async () => {
  const r = await fetch(`${base}/me/server-info`, { headers: asUser(member) });
  assert.equal(r.status, 200);
  const b = await r.json();
  assert.equal(b.fingerprint, null);
  assert.equal(b.tlsPort, null);
});

test("viewer: profile and server-info allowed, tokens 403; invalid user_id on POST writes nothing", async () => {
  const viewer = users.createUser({ email: "v@profelis.com.tr", role: "viewer" });
  const get = (p) => fetch(`${base}${p}`, { headers: asUser(viewer) });
  assert.equal((await get("/me")).status, 200);
  assert.equal((await get("/me/server-info")).status, 200);
  assert.equal((await get("/me/tokens")).status, 403);
  const adm = users.createUser({ email: "a4@profelis.com.tr", role: "admin" });
  const before = db.prepare("SELECT COUNT(*) n FROM remote_sources").get().n;
  const r = await fetch(`${base}/remote-sources`, {
    method: "POST",
    headers: json(asUser(adm)),
    body: JSON.stringify({ label: "x", host: "h.example", user_id: "nope", enabled: false }),
  });
  assert.equal(r.status, 400);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM remote_sources").get().n, before);
});
