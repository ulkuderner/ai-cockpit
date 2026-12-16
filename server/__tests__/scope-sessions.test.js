/**
 * @file Per-project read scoping on the session data endpoints.
 */

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccam-scope-sessions-"));
process.env.CLAUDE_HOME = path.join(root, "claude");
process.env.DASHBOARD_CODEX_HOME = path.join(root, "codex");
process.env.DASHBOARD_DATA_DIR = path.join(root, "data");
process.env.DASHBOARD_DB_PATH = path.join(root, "test.db");
process.env.AI_COCKPIT_HOME = path.join(root, "cockpit");
process.env.DASHBOARD_REMOTE_SYNC_MS = "0";
process.env.HOME = path.join(root, "home"); // subscriptions look at ~/.claude
fs.mkdirSync(path.join(root, "home", ".claude"), { recursive: true });
delete process.env.DASHBOARD_TOKEN;
delete process.env.DASHBOARD_TOKEN_FILE;
const { createApp, startServer } = require("../index");
const { db } = require("../db");
const auth = require("../lib/auth");
const { scopeFor, scopeSql } = require("../lib/scope");
const { seedTwoProjects } = require("./helpers/two-projects");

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

const as = (u) => ({ cookie: `cockpit_session=${auth.createSession(u.id).cookieValue}` });
const get = (p, u) => fetch(`${base}${p}`, { headers: as(u) });
const getJson = async (p, u) => (await get(p, u)).json();
const ids = (r) => r.sessions.map((s) => s.id).sort();

test("scopeFor fails closed without a user", () => {
  assert.equal(scopeFor(undefined).size, 0);
  assert.equal(scopeFor(null).size, 0);
  assert.equal(scopeSql(undefined).sql, "0=1");
  assert.equal(require("../lib/scope").canSeeProject(undefined, "x"), false);
  assert.equal(scopeFor(require("../lib/auth").SYSTEM_USER), null);
});

test("scopeFor / scopeSql semantics", () => {
  assert.equal(scopeFor(f.admin), null);
  assert.deepEqual([...scopeFor(f.member)], ["github.com/acme/p1"]);
  assert.deepEqual(scopeSql(f.admin), { sql: "1=1", params: [] });
  assert.equal(scopeSql(f.member).sql, "s.project_key IN (?)");
  const none = { id: "nobody", role: "member", all_projects: 0 };
  assert.equal(scopeSql(none).sql, "0=1");
});

test("session list: member sees only P1, admin sees all three", async () => {
  assert.deepEqual(ids(await getJson("/sessions", f.member)), [f.p1Session]);
  assert.deepEqual(ids(await getJson("/sessions", f.admin)), [
    f.nullSession,
    f.p1Session,
    f.p2Session,
  ]);
});

test("session detail and sub-routes answer 404 out of scope", async () => {
  assert.equal((await get(`/sessions/${f.p1Session}`, f.member)).status, 200);
  for (const sub of ["", "/transcript", "/transcripts", "/stats", "/lanes"]) {
    assert.equal((await get(`/sessions/${f.p2Session}${sub}`, f.member)).status, 404, sub);
    assert.equal((await get(`/sessions/${f.nullSession}${sub}`, f.member)).status, 404, sub);
  }
  assert.equal((await get(`/sessions/${f.p2Session}`, f.admin)).status, 200);
});

test("agents and events lists carry no P2 or null-project rows", async () => {
  const a = await getJson("/agents", f.member);
  assert.deepEqual(
    a.agents.map((x) => x.id),
    [`${f.p1Session}-agent`]
  );
  assert.equal((await get(`/agents/${f.p2Session}-agent`, f.member)).status, 404);
  const e = await getJson("/events", f.member);
  assert.deepEqual([...new Set(e.events.map((x) => x.session_id))], [f.p1Session]);
  assert.equal(e.total, 1);
  const forced = await getJson(`/events?session_id=${f.p2Session}`, f.member);
  assert.equal(forced.total, 0);
  assert.equal((await getJson("/agents", f.admin)).agents.length, 3);
});

test("stats, analytics and cost include only P1", async () => {
  const s = await getJson("/stats", f.member);
  assert.equal(s.total_sessions, 1);
  assert.equal(s.total_events, 1);
  const an = await getJson("/analytics", f.member);
  assert.equal(an.tokens.total_input, 1000);
  const p1Cost = (await getJson(`/pricing/cost/${f.p1Session}`, f.member)).total_cost;
  assert.ok(p1Cost > 0);
  assert.equal(an.total_cost, p1Cost);
  assert.equal((await getJson("/pricing/cost", f.member)).total_cost, p1Cost);
  assert.equal((await get(`/pricing/cost/${f.p2Session}`, f.member)).status, 404);
  const adminAn = await getJson("/analytics", f.admin);
  assert.equal(adminAn.tokens.total_input, 5071000);
});

test("?owner=me narrows to the caller's own sessions", async () => {
  db.prepare("UPDATE sessions SET owner_user_id = ? WHERE id = ?").run(f.admin.id, f.p1Session);
  assert.deepEqual(ids(await getJson("/sessions?owner=me", f.admin)), [
    f.nullSession,
    f.p1Session,
    f.p2Session,
  ]);
  db.prepare("UPDATE sessions SET owner_user_id = ? WHERE id = ?").run(f.member.id, f.p1Session);
  assert.deepEqual(ids(await getJson("/sessions?owner=me", f.admin)), [f.nullSession, f.p2Session]);
  assert.deepEqual(ids(await getJson("/sessions?owner=me", f.member)), [f.p1Session]);
});

test("sessions facets list only values of visible sessions", async () => {
  db.prepare("UPDATE sessions SET source = 'box-p2' WHERE id = ?").run(f.p2Session);
  const m = await getJson("/sessions/facets", f.member);
  assert.ok(!m.sources.includes("box-p2"));
  const a = await getJson("/sessions/facets", f.admin);
  assert.ok(a.sources.includes("box-p2"));
});

test("workflows: P2 session drill-in is 404 and aggregates cover P1 only", async () => {
  assert.equal((await get(`/workflows/session/${f.p2Session}`, f.member)).status, 404);
  assert.equal((await get(`/workflows/session/${f.p1Session}`, f.member)).status, 200);
  const m = await getJson("/workflows", f.member);
  const tok = (r) => r.modelDelegation.tokensByModel.reduce((n, x) => n + x.input_tokens, 0);
  assert.equal(tok(m), 1000);
  assert.equal(tok(await getJson("/workflows", f.admin)), 5071000);
  db.prepare(
    "INSERT INTO workflows (run_id, session_id, status) VALUES ('wf-p2', ?, 'completed')"
  ).run(f.p2Session);
  assert.equal((await getJson("/workflows/runs", f.member)).total, 0);
  assert.equal((await get("/workflows/runs/wf-p2", f.member)).status, 404);
  assert.equal((await get("/workflows/runs/wf-p2", f.admin)).status, 200);
});

test("plan work list excludes out-of-scope sessions", async () => {
  const { loadWork } = require("../routes/plan");
  const ids = (u) =>
    loadWork(u)
      .map((w) => w.id)
      .filter(Boolean);
  assert.deepEqual(ids(f.member), [f.p1Session]);
  assert.equal(ids(f.admin).length, 3);
  assert.equal(loadWork(undefined).length, 0);
  assert.equal((await get("/plan", f.member)).status, 200);
});

test("POST /agents into an out-of-scope or missing session is 404", async () => {
  const post = (sid, u) =>
    fetch(`${base}/agents`, {
      method: "POST",
      headers: { ...as(u), "content-type": "application/json" },
      body: JSON.stringify({ id: `new-${sid}`, session_id: sid, name: "x" }),
    });
  assert.equal((await post(f.p2Session, f.member)).status, 404);
  assert.equal((await post("nope", f.member)).status, 404);
  assert.equal((await post(f.p1Session, f.member)).status, 201);
});

test("GET /plan: unplanned repos come only from visible sessions", async () => {
  const repo = (n) => {
    const d = path.join(root, n);
    fs.mkdirSync(path.join(d, ".git"), { recursive: true });
    return d;
  };
  for (const [id, n] of [
    [f.p1Session, "repo-one"],
    [f.p2Session, "repo-two"],
    [f.nullSession, "repo-three"],
  ]) {
    db.prepare("UPDATE sessions SET status = 'active', cwd = ? WHERE id = ?").run(repo(n), id);
  }
  const m = await get("/plan", f.member);
  const body = await m.text();
  assert.equal(m.status, 200);
  assert.deepEqual(
    JSON.parse(body).unplanned.map((u) => u.name),
    ["repo-one"]
  );
  for (const hidden of ["repo-two", "repo-three", f.p2Session, f.nullSession]) {
    assert.ok(!body.includes(hidden), hidden);
  }
  const a = await getJson("/plan", f.admin);
  assert.deepEqual(a.unplanned.map((u) => u.name).sort(), ["repo-one", "repo-three", "repo-two"]);
});

test("GET /limits/subscriptions: per-provider counts cover visible sessions only", async () => {
  const claude = (r) => r.items.find((i) => i.provider === "claude");
  assert.equal(claude(await getJson("/limits/subscriptions", f.member)).sessions_today, 1);
  assert.equal(claude(await getJson("/limits/subscriptions", f.admin)).sessions_today, 3);
});
