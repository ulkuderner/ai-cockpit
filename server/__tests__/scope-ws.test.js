/**
 * @file Per-project filtering of WebSocket broadcasts and push notifications, plus
 * WebSocket session hardening (Origin check on cookie upgrades, revalidation on broadcast).
 */

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccam-scope-ws-"));
process.env.CLAUDE_HOME = path.join(root, "claude");
process.env.DASHBOARD_CODEX_HOME = path.join(root, "codex");
process.env.DASHBOARD_DATA_DIR = path.join(root, "data");
process.env.DASHBOARD_DB_PATH = path.join(root, "test.db");
process.env.AI_COCKPIT_HOME = path.join(root, "cockpit");
process.env.DASHBOARD_REMOTE_SYNC_MS = "0";
process.env.DASHBOARD_ALLOWED_HOSTS = "kokpit.profelis.com.tr";
process.env.HOME = path.join(root, "home");
fs.mkdirSync(path.join(root, "home", ".claude"), { recursive: true });
delete process.env.DASHBOARD_TOKEN;
delete process.env.DASHBOARD_TOKEN_FILE;
const WebSocket = require("ws");
const webpush = require("web-push");
const { createApp, startServer } = require("../index");
const { db } = require("../db");
const auth = require("../lib/auth");
const users = require("../lib/users");
const { broadcast } = require("../websocket");
const { sendPushToAll } = require("../lib/push");
const { projectKeyForPayload } = require("../lib/scope");
const { seedTwoProjects, P1, P2 } = require("./helpers/two-projects");

let server, port, f;
const ORIGIN = () => `http://127.0.0.1:${port}`;
before(async () => {
  server = await startServer(createApp(), 0);
  port = server.address().port;
});
after(async () => {
  server.close();
  server.closeAllConnections();
  await once(server, "close");
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const cookieFor = (u) => auth.createSession(u.id).cookieValue;

/** Open a socket; resolves { ws, msgs } once open, or { status } when the upgrade is refused. */
function connect(headers, query = "") {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws${query}`, { headers });
    const msgs = [];
    ws.on("message", (m) => msgs.push(JSON.parse(String(m))));
    ws.on("open", () => resolve({ ws, msgs }));
    ws.on("unexpected-response", (_req, res) => resolve({ status: res.statusCode }));
    ws.on("error", () => {});
  });
}
const asUser = (u, origin = ORIGIN()) =>
  connect({ cookie: `cockpit_session=${cookieFor(u)}`, origin });

/** Broadcast a system sentinel and wait until every client got it; returns the types seen before it. */
async function flush(...clients) {
  const tag = `sentinel-${Math.random()}`;
  broadcast("update_status", { tag });
  const seen = (c) => c.msgs.some((m) => m.data?.tag === tag);
  for (let i = 0; i < 200 && !clients.every(seen); i++) await new Promise((r) => setTimeout(r, 5));
  return clients.map((c) => {
    const out = c.msgs
      .filter((m) => m.type !== "update_status")
      .map((m) => m.data.session_id ?? m.type);
    c.msgs.length = 0;
    return out;
  });
}

// Runs first: the users table is still empty, so these sockets open in single-user mode.
test("single-user sockets are closed once users exist, unless they used a token header", async () => {
  const token = "s".repeat(32);
  process.env.DASHBOARD_TOKEN = token;
  let header, query;
  try {
    header = await connect({ "x-dashboard-token": token });
    query = await connect({}, `?token=${token}`);
  } finally {
    delete process.env.DASHBOARD_TOKEN;
  }
  assert.ok(header.ws && query.ws);
  f = seedTwoProjects(db);
  const closed = once(query.ws, "close");
  const [h] = await flush(header);
  await closed;
  assert.deepEqual(h, []);
  assert.equal(header.ws.readyState, WebSocket.OPEN);
  header.ws.close();
});

test("projectKeyForPayload resolves direct keys, sessions and runs", () => {
  assert.equal(projectKeyForPayload("session_updated", { id: "x", project_key: P2 }), P2);
  assert.equal(projectKeyForPayload("session_updated", { id: "x", project_key: null }), null);
  assert.equal(projectKeyForPayload("new_event", { session_id: f.p1Session }), P1);
  assert.equal(projectKeyForPayload("x", { sessionId: f.p2Session }), P2);
  assert.equal(projectKeyForPayload("x", { session: { id: f.p2Session } }), P2);
  assert.equal(projectKeyForPayload("new_event", { session_id: f.nullSession }), null);
  assert.equal(projectKeyForPayload("new_event", { session_id: "missing" }), null);
  assert.equal(projectKeyForPayload("run_status", { id: f.p2Run }), P2);
  assert.equal(projectKeyForPayload("run_question", { runId: f.p1Run }), P1);
  assert.equal(projectKeyForPayload("x", { run_id: f.p2Flow }), P2);
  assert.equal(projectKeyForPayload("run_stream", { id: "unknown-run" }), null);
  assert.equal(projectKeyForPayload("update_status", { version: 1 }), undefined);
  assert.equal(projectKeyForPayload("alert_updated", { acked_all: true }), undefined);
  assert.equal(projectKeyForPayload("alert_updated", { id: 3, session_id: null }), null);
  assert.equal(projectKeyForPayload("alert_triggered", { session_id: null }), null);
  assert.equal(projectKeyForPayload("brand_new_type", { foo: 1 }), null);
  assert.equal(projectKeyForPayload("import.progress", { importId: "i" }), null);
});

test("broadcast: member gets P1 only, admin gets P1, P2 and project-less", async () => {
  const admin = await asUser(f.admin);
  const member = await asUser(f.member);
  assert.ok(admin.ws && member.ws);
  broadcast("new_event", { session_id: f.p2Session });
  broadcast("agent_updated", { session_id: f.p1Session });
  broadcast("new_event", { session_id: f.nullSession });
  broadcast("brand_new_type", { foo: 1 }); // unknown type: default closed
  const [a, m] = await flush(admin, member);
  assert.deepEqual(a, [f.p2Session, f.p1Session, f.nullSession, "brand_new_type"]);
  assert.deepEqual(m, [f.p1Session]);

  // Revoking P1 while connected takes effect on the next broadcast (scopeFor is uncached).
  users.setProjectAccess(f.member.id, []);
  broadcast("new_event", { session_id: f.p1Session });
  const [a2, m2] = await flush(admin, member);
  assert.deepEqual(a2, [f.p1Session]);
  assert.deepEqual(m2, []);
  users.setProjectAccess(f.member.id, [P1]);
  admin.ws.close();
  member.ws.close();
});

test("run_handoff carries runId: project member receives it, another project's member does not", async () => {
  const member = await asUser(f.member);
  assert.ok(member.ws);
  broadcast("run_handoff", { runId: f.p2Run, rootRunId: "r", fromRunId: "a", toRunId: f.p2Run });
  broadcast("run_handoff", { runId: f.p1Run, rootRunId: "r", fromRunId: "a", toRunId: f.p1Run });
  const [m] = await flush(member);
  assert.deepEqual(m, ["run_handoff"]);
  member.ws.close();
});

test("multi-user mode: upgrade without a cookie is refused", async () => {
  assert.equal((await connect({ origin: ORIGIN() })).status, 401);
});

test("cookie upgrade checks Origin; sibling subdomains and missing Origin are refused", async () => {
  assert.equal((await asUser(f.member, "https://evil.example")).status, 403);
  assert.equal((await asUser(f.member, "https://x.profelis.com.tr")).status, 403);
  assert.equal((await asUser(f.member, "http://127.0.0.1:1")).status, 403); // other loopback port
  assert.equal((await asUser(f.member, `http://localhost:${port + 1}`)).status, 403);
  assert.equal((await connect({ cookie: `cockpit_session=${cookieFor(f.member)}` })).status, 403);
  const ok = await asUser(f.member, "https://kokpit.profelis.com.tr");
  assert.ok(ok.ws);
  ok.ws.close();
});

test("token-header auth is exempt from the Origin check", async () => {
  process.env.DASHBOARD_TOKEN = "t".repeat(32);
  try {
    const c = await connect({
      "x-dashboard-token": "t".repeat(32),
      origin: "https://evil.example",
    });
    assert.ok(c.ws);
    c.ws.close();
  } finally {
    delete process.env.DASHBOARD_TOKEN;
  }
});

test("destroyed session or deactivated user: socket is closed and gets no further events", async () => {
  const cookie = cookieFor(f.member);
  const a = await connect({ cookie: `cockpit_session=${cookie}`, origin: ORIGIN() });
  auth.destroySession(cookie);
  const closedA = once(a.ws, "close");
  broadcast("agent_updated", { session_id: f.p1Session });
  await closedA;
  assert.deepEqual(a.msgs, []);

  const b = await asUser(f.member);
  users.updateUser(f.member.id, { active: 0 });
  const closedB = once(b.ws, "close");
  broadcast("update_status", { x: 1 });
  await closedB;
  assert.deepEqual(b.msgs, []);
  users.updateUser(f.member.id, { active: 1 });
});

test("push: subscription stores the owner; sends are filtered by project and active owner", async () => {
  const subscribe = (u, endpoint) =>
    fetch(`${ORIGIN()}/api/push/subscribe`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: `cockpit_session=${cookieFor(u)}`,
        origin: ORIGIN(),
      },
      body: JSON.stringify({ endpoint, keys: { p256dh: "k", auth: "a" } }),
    });
  assert.equal((await subscribe(f.admin, "https://push.test/admin")).status, 200);
  assert.equal((await subscribe(f.member, "https://push.test/member")).status, 200);
  const owner = (e) =>
    db.prepare("SELECT user_id FROM push_subscriptions WHERE endpoint = ?").get(e).user_id;
  assert.equal(owner("https://push.test/admin"), f.admin.id);
  assert.equal(owner("https://push.test/member"), f.member.id);

  const real = webpush.sendNotification;
  const sent = [];
  webpush.sendNotification = async (sub) => sent.push(sub.endpoint);
  const run = async (opts) => {
    sent.length = 0;
    await sendPushToAll(db, "t", "b", opts);
    return sent.sort();
  };
  try {
    assert.deepEqual(await run({ projectKey: P2 }), ["https://push.test/admin"]);
    assert.deepEqual(await run({ projectKey: null }), ["https://push.test/admin"]);
    assert.deepEqual(await run({ projectKey: P1 }), [
      "https://push.test/admin",
      "https://push.test/member",
    ]);
    assert.deepEqual(await run(), ["https://push.test/admin"]); // no key: unrestricted only
    assert.deepEqual(await run({ everyone: true }), [
      "https://push.test/admin",
      "https://push.test/member",
    ]);
    // Stale-task push is scoped to the board's project.
    const inputs = require("../lib/suggestions/inputs");
    const stale = (id) => ({ tasks: [{ id, owner: "ben", stale: true, lastActivityAt: "t" }] });
    const viaSweep = async (id, boardCfg) => {
      let opts;
      await inputs.sweep({
        collectImpl: async () => stale(id),
        boardCfg,
        push: async (_t, _b, o) => (opts = o),
      });
      return run(opts);
    };
    assert.deepEqual(await viaSweep("7", { provider: "github", repo: "acme/p2" }), [
      "https://push.test/admin",
    ]);
    assert.deepEqual(await viaSweep("8", { provider: "github", repo: "acme/p1" }), [
      "https://push.test/admin",
      "https://push.test/member",
    ]);
    assert.deepEqual(await viaSweep("9", null), ["https://push.test/admin"]);
    users.updateUser(f.member.id, { active: 0 });
    assert.deepEqual(await run({ projectKey: P1 }), ["https://push.test/admin"]);
    users.updateUser(f.member.id, { active: 1 });
  } finally {
    webpush.sendNotification = real;
  }
});

test("push/send relays only to the caller's own subscriptions", async () => {
  // Subscriptions from the previous test: push.test/admin (admin), push.test/member (member).
  const relay = (u) =>
    fetch(`${ORIGIN()}/api/push/send`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: `cockpit_session=${cookieFor(u)}`,
        origin: ORIGIN(),
      },
      body: JSON.stringify({ title: "P2 oturumu", body: "gizli özet" }),
    });
  const real = webpush.sendNotification;
  const sent = [];
  webpush.sendNotification = async (sub) => sent.push(sub.endpoint);
  const pushLib = require("../lib/push");
  const realNative = pushLib.showNativeNotificationIfElectron;
  const native = [];
  pushLib.showNativeNotificationIfElectron = (t) => native.push(t) > 0;
  try {
    const m = await relay(f.member);
    assert.equal(m.status, 200);
    assert.deepEqual(sent, ["https://push.test/member"]);
    assert.deepEqual(native, []); // no ayar:yaz: nothing on the server host's screen
    sent.length = 0;
    const a = await relay(f.admin);
    assert.equal(a.status, 200);
    assert.deepEqual(sent, ["https://push.test/admin"]);
    assert.deepEqual(native, ["P2 oturumu"]);
  } finally {
    webpush.sendNotification = real;
    pushLib.showNativeNotificationIfElectron = realNative;
  }
});

test("DELETE push/subscribe removes only the caller's own subscription", async () => {
  const del = (u, endpoint) =>
    fetch(`${ORIGIN()}/api/push/subscribe`, {
      method: "DELETE",
      headers: {
        "content-type": "application/json",
        cookie: `cockpit_session=${cookieFor(u)}`,
        origin: ORIGIN(),
      },
      body: JSON.stringify({ endpoint }),
    });
  const exists = (e) => !!db.prepare("SELECT 1 FROM push_subscriptions WHERE endpoint = ?").get(e);
  assert.equal((await del(f.member, "https://push.test/admin")).status, 404);
  assert.ok(exists("https://push.test/admin"));
  assert.equal((await del(f.admin, "https://push.test/member")).status, 404);
  assert.ok(exists("https://push.test/member"));
  assert.equal((await del(f.member, "https://push.test/member")).status, 200);
  assert.ok(!exists("https://push.test/member"));
  assert.equal((await del(f.member, "https://push.test/nope")).status, 404);
});
