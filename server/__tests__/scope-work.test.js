/**
 * @file Per-project scoping on runs, flows, dispatches, the work board, exports and server file
 * access, plus approval ownership.
 */

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccam-scope-work-"));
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
const users = require("../lib/users");
const runQuestions = require("../lib/run-questions");
const { workRepo } = require("../lib/plan");
const { assertCwdAllowed } = require("../lib/scope");
const { seedTwoProjects } = require("./helpers/two-projects");

let server, base, f, p1dir, p2dir;

function mkRepo(name, remote) {
  const d = path.join(root, "home", "code", name);
  fs.mkdirSync(d, { recursive: true });
  // A bare-minimum .git written by hand: tests must not spawn git themselves.
  for (const sub of ["objects", "refs/heads"])
    fs.mkdirSync(path.join(d, ".git", sub), { recursive: true });
  fs.writeFileSync(path.join(d, ".git", "HEAD"), "ref: refs/heads/main\n");
  fs.writeFileSync(
    path.join(d, ".git", "config"),
    `[core]\n\trepositoryformatversion = 0\n\tbare = false\n[remote "origin"]\n\turl = ${remote}\n`
  );
  fs.writeFileSync(path.join(d, "x.txt"), "x");
  fs.writeFileSync(path.join(d, "CLAUDE.md"), `# ${name}`);
  fs.writeFileSync(path.join(d, "plan.md"), "# Plan\n\n### Task 1: One\n");
  return fs.realpathSync(d);
}

before(async () => {
  f = seedTwoProjects(db);
  p1dir = mkRepo("p1", "https://github.com/acme/p1.git");
  p2dir = mkRepo("p2", "git@github.com:acme/p2.git");
  fs.symlinkSync(p2dir, path.join(p1dir, "link"));
  fs.writeFileSync(path.join(root, "home", ".claude", "CLAUDE.md"), "# global");
  for (const [id, d] of [
    [f.p1Session, p1dir],
    [f.p2Session, p2dir],
  ])
    db.prepare("UPDATE sessions SET cwd = ? WHERE id = ?").run(d, id);
  for (const [id, d] of [
    [f.p1Run, p1dir],
    [f.p1RunOther, p1dir],
    [f.p2Run, p2dir],
  ])
    db.prepare("UPDATE dashboard_runs SET cwd = ? WHERE id = ?").run(d, id);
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
const send = (method, p, u, body, headers = as(u)) =>
  fetch(`${base}${p}`, {
    method,
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const q = (p) => encodeURIComponent(p);

test("assertCwdAllowed: remote and machine-local keys, 403 outside scope", () => {
  assert.doesNotThrow(() => assertCwdAllowed(f.member, p1dir));
  assert.doesNotThrow(() => assertCwdAllowed(f.admin, p2dir));
  for (const bad of [p2dir, `${p1dir}/../p2`, path.join(p1dir, "link"), "/nope", undefined]) {
    assert.throws(
      () => assertCwdAllowed(f.member, bad),
      (e) => e.status === 403,
      String(bad)
    );
  }
  const local = path.join(root, "home", "code", "local-only");
  fs.mkdirSync(local);
  const key = require("../lib/project-key").projectKey({ cwd: local });
  assert.throws(
    () => assertCwdAllowed(f.member, local),
    (e) => e.status === 403
  );
  users.setProjectAccess(f.member.id, ["github.com/acme/p1", key]);
  assert.doesNotThrow(() => assertCwdAllowed(f.member, local));
  users.setProjectAccess(f.member.id, ["github.com/acme/p1"]);
});

test("run and flow lists hide P2; P2 details answer 404", async () => {
  const hist = (await getJson("/run/history", f.member)).items.map((r) => r.id).sort();
  assert.deepEqual(hist, [f.p1Run, f.p1RunOther]);
  assert.ok((await getJson("/run/history", f.admin)).items.some((r) => r.id === f.p2Run));
  assert.equal((await get(`/run/${f.p2Run}`, f.member)).status, 404);
  assert.equal((await get(`/run/${f.p2Run}/questions`, f.member)).status, 404);
  assert.equal((await get(`/run/${f.p1Run}/questions`, f.member)).status, 200);
  assert.equal((await send("DELETE", `/run/${f.p2Run}`, f.member)).status, 404);

  const flows = (await getJson("/flows", f.member)).runs.map((r) => r.id).sort();
  assert.deepEqual(flows, [f.p1Flow, f.p1FlowOther]);
  assert.equal((await getJson("/flows", f.admin)).runs.length, 3);
  assert.equal((await get(`/flows/${f.p2Flow}`, f.member)).status, 404);
  assert.equal((await get(`/flows/${f.p2Flow}/file?path=x`, f.member)).status, 404);
  assert.equal((await send("POST", `/flows/${f.p2Flow}/stop`, f.member, {})).status, 404);
  assert.equal((await get(`/flows/${f.p1Flow}`, f.member)).status, 200);
  assert.equal((await get(`/flows/${f.p2Flow}`, f.admin)).status, 200);
});

test("starting work outside scope is 403", async () => {
  const r = await send("POST", "/run", f.member, { prompt: "hi", cwd: p2dir });
  assert.equal(r.status, 403);
  const fl = await send("POST", "/flows", f.member, { cwd: p2dir, flow: "demo" });
  assert.equal(fl.status, 403);
  const inst = await send("POST", "/flows/install", f.member, { cwd: p2dir });
  assert.equal(inst.status, 403);
  assert.ok(!fs.existsSync(path.join(p2dir, ".ai-cockpit")));
  const wt = await send("POST", "/worktrees/remove", f.member, { path: p2dir });
  assert.equal(wt.status, 403);
});

test("file access stays under allowed project roots (realpath)", async () => {
  const files = await get(`/run/files?cwd=${q(p1dir)}`, f.member);
  assert.equal(files.status, 200);
  assert.ok((await files.json()).items.includes("x.txt"));
  for (const bad of [p2dir, `${p1dir}/../p2`, path.join(p1dir, "link")]) {
    assert.equal((await get(`/run/files?cwd=${q(bad)}`, f.member)).status, 403, bad);
  }
  assert.equal((await get(`/run/files?cwd=${q(p2dir)}`, f.admin)).status, 200);
  const cwds = (await getJson("/run/cwds", f.member)).items.map((i) => i.path);
  assert.ok(cwds.includes(p1dir));
  assert.ok(!cwds.includes(p2dir));
  assert.ok((await getJson("/run/cwds", f.admin)).items.some((i) => i.path === p2dir));
  assert.equal((await get(`/community/dirs?path=${q(p2dir)}`, f.member)).status, 403);
});

test("approvals: a member approves only their own run; unowned only admin/lead", async () => {
  const ask = (runId, cwd) =>
    runQuestions.register(runId, {
      toolUseId: `t-${runId}`,
      questions: [{ question: "Devam?", options: [{ label: "evet" }, { label: "hayir" }] }],
      cwd,
    }).qid;
  const answer = (runId, qid, u) =>
    send("POST", `/run/${runId}/questions/${qid}/answer`, u, { index: 0, selected: ["evet"] });
  const own = ask(f.p1Run, p1dir);
  const other = ask(f.p1RunOther, p1dir);
  const hidden = ask(f.p2Run, p2dir);
  assert.equal((await answer(f.p1RunOther, other, f.member)).status, 403);
  assert.equal((await answer(f.p2Run, hidden, f.member)).status, 404);
  assert.equal((await answer(f.p1Run, own, f.member)).status, 200);
  assert.equal((await answer(f.p1RunOther, other, f.admin)).status, 200);

  db.prepare("UPDATE dashboard_runs SET owner_user_id = NULL WHERE id = ?").run(f.p1RunOther);
  const q2 = runQuestions.register(f.p1RunOther, {
    toolUseId: "t-unowned",
    questions: [{ question: "Tekrar?", options: [{ label: "evet" }] }],
    cwd: p1dir,
  }).qid;
  assert.equal((await answer(f.p1RunOther, q2, f.member)).status, 403);
  const lead = users.createUser({ email: "lead@profelis.com.tr", role: "lead" });
  assert.equal((await answer(f.p1RunOther, q2, lead)).status, 200);

  const gate = (id, u) => send("POST", `/flows/${id}/gate`, u, { action: "approve" });
  assert.equal((await gate(f.p2Flow, f.member)).status, 404);
  assert.equal((await gate(f.p1FlowOther, f.member)).status, 403);
  // Own run passes the ownership check; the run is not at a gate, so 409.
  assert.equal((await gate(f.p1Flow, f.member)).status, 409);
  assert.equal((await gate(f.p1FlowOther, f.admin)).status, 409);
});

test("decisions and their export carry no P2 record", async () => {
  const p1 = workRepo(p1dir);
  const p2 = workRepo(p2dir);
  assert.equal((await get(`/decisions/export?project=${q(p2)}&format=json`, f.member)).status, 404);
  assert.equal((await get(`/decisions/designs?project=${q(p2)}`, f.member)).status, 404);
  assert.equal((await get(`/decisions?project=${q(p2)}`, f.member)).status, 404);
  const exp = await get(`/decisions/export?project=${q(p1)}&format=json`, f.member);
  assert.equal(exp.status, 200);
  const body = await exp.text();
  assert.ok(body.includes(f.p1Run));
  assert.ok(!body.includes(f.p2Run) && !body.includes(p2));
  const list = await (await get("/decisions", f.member)).text();
  assert.ok(list.includes(f.p1Run) && !list.includes(f.p2Run));
  const projects = (await getJson("/decisions/projects", f.member)).projects.map((p) => p.root);
  assert.ok(!projects.includes(p2));
  const adminExp = await get(`/decisions/export?project=${q(p2)}&format=json`, f.admin);
  assert.ok((await adminExp.text()).includes(f.p2Run));
});

test("work board: a member without the board's project gets 404", async () => {
  const community = require("../lib/community");
  community.writeConfig({
    provider: "local",
    localPath: p2dir,
    planFile: "plan.md",
    staleHours: 4,
  });
  for (const p of ["/community/board", "/community/members", "/community/tasks/1/review"]) {
    assert.equal((await get(p, f.member)).status, 404, p);
  }
  assert.notEqual((await get("/community/board", f.admin)).status, 404);
  community.writeConfig({
    provider: "local",
    localPath: p1dir,
    planFile: "plan.md",
    staleHours: 4,
  });
  assert.notEqual((await get("/community/board", f.member)).status, 404);
  fs.rmSync(path.join(process.env.AI_COCKPIT_HOME, "community.json"), { force: true });
});

test("agent tokens act only on runs and projects in the owner's scope", async () => {
  const { token } = users.createAgentToken(f.member.id);
  const hook = (p, body, runId) =>
    send("POST", `/hooks/${p}`, null, body, {
      authorization: `Bearer ${token}`,
      ...(runId ? { "x-cockpit-run-key": runQuestions.issueKey(runId) } : {}),
    });
  const qs = { tool_use_id: "tok", questions: [{ question: "?", options: [{ label: "a" }] }] };
  assert.equal((await hook(`run-questions/${f.p2Run}`, qs, f.p2Run)).status, 404);
  assert.equal((await hook(`run-questions/${f.p1Run}`, qs, f.p1Run)).status, 200);

  const p2 = workRepo(p2dir);
  db.prepare(
    `INSERT INTO ag_ui_interrupts (thread_id, interrupt_id, project, reason, asked_at)
     VALUES ('th', 'i1', ?, 'confirmation', '2026-12-16T00:00:00Z')`
  ).run(p2);
  const resume = {
    events: [
      {
        type: "RUN_STARTED",
        threadId: "th",
        input: { resume: [{ interruptId: "i1", status: "cancelled" }] },
      },
    ],
  };
  assert.equal((await hook("ag-ui/events", { cwd: p2dir, ...resume })).status, 404);
  const ok = await hook("ag-ui/events", { cwd: p1dir, ...resume });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).closed, 0);
  assert.equal(
    db.prepare("SELECT status FROM ag_ui_interrupts WHERE thread_id = 'th'").get().status,
    "pending"
  );
});

test("GET /plan lists configured plans only for visible projects", async () => {
  const plan = require("../lib/plan");
  plan.writeState({
    plans: [
      { id: "plan-one", name: "One", file: path.join(p1dir, "plan.md") },
      { id: "plan-two", name: "Two", file: path.join(p2dir, "plan.md") },
    ],
    tasks: {},
    order: {},
  });
  const ids = (r) => r.plans.map((p) => p.id);
  const m = await get("/plan", f.member);
  const body = await m.text();
  assert.ok(ids(JSON.parse(body)).includes("plan-one"));
  assert.ok(!body.includes("plan-two") && !body.includes(p2dir));
  assert.ok(ids(await getJson("/plan", f.admin)).includes("plan-two"));
  const patch = (id, u) => send("PATCH", `/plan/${id}/tasks/1`, u, { status: "done" });
  assert.equal((await patch("plan-two", f.member)).status, 404);
  assert.equal((await patch("plan-one", f.member)).status, 200);
  assert.equal((await send("PUT", "/plan/plan-two/order", f.member, { order: [] })).status, 404);
});

test("alerts, dispatches, rereads, telemetry, memory map and worktrees cover P1 only", async () => {
  for (const [sid, n] of [
    [f.p1Session, "p1"],
    [f.p2Session, "p2"],
    [f.nullSession, "null"],
  ]) {
    db.prepare(
      "INSERT INTO alert_rules (id, name, rule_type, config) VALUES (?, ?, 'token_threshold', '{}')"
    ).run(`rule-${n}`, `rule-${n}`);
    db.prepare(
      "INSERT INTO alert_events (rule_id, rule_name, rule_type, session_id, message) VALUES (?, ?, 'token_threshold', ?, ?)"
    ).run(`rule-${n}`, `rule-${n}`, sid, `alert-${n}`);
    db.prepare(
      "INSERT INTO events (session_id, event_type, tool_name, data) VALUES (?, 'PreToolUse', 'Agent', ?)"
    ).run(sid, JSON.stringify({ tool_input: { prompt: `dispatch-${n}` } }));
    db.prepare(
      "INSERT INTO events (session_id, event_type, tool_name, data, created_at) VALUES (?, 'PreToolUse', 'Read', ?, datetime('now'))"
    ).run(sid, JSON.stringify({ tool_input: { file_path: `/tmp/${n}.md` } }));
  }
  const al = await getJson("/alerts", f.member);
  assert.deepEqual(
    al.alerts.map((a) => a.message),
    ["alert-p1"]
  );
  assert.equal(al.total, 1);
  assert.equal(al.unacked, 1);
  const p2Alert = db.prepare("SELECT id FROM alert_events WHERE message = 'alert-p2'").get().id;
  assert.equal((await send("POST", `/alerts/${p2Alert}/ack`, f.member, {})).status, 404);
  assert.equal(
    (await (await send("POST", "/alerts/ack-all", f.member, {})).json()).acknowledged,
    1
  );
  assert.equal((await getJson("/alerts", f.admin)).unacked, 2);

  const d = await getJson("/dispatches", f.member);
  assert.deepEqual(
    d.items.map((i) => i.prompt),
    ["dispatch-p1"]
  );
  assert.equal((await getJson("/dispatches", f.admin)).items.length, 3);
  assert.equal((await getJson(`/dispatches?session=${f.p2Session}`, f.member)).items.length, 0);

  assert.equal((await getJson("/rereads", f.member)).total_reads, 1);
  assert.equal((await getJson("/rereads", f.admin)).total_reads, 3);

  const t = await getJson("/telemetry", f.member);
  assert.equal(t.all_time.input, 1000);

  const mm = await getJson("/memory-map", f.member);
  const files = mm.files.map((x) => x.path);
  assert.ok(files.includes(path.join(p1dir, "CLAUDE.md")));
  assert.ok(!files.some((x) => x.startsWith(p2dir) || x.includes(`${path.sep}.claude${path.sep}`)));
  const adminFiles = (await getJson("/memory-map", f.admin)).files.map((x) => x.path);
  assert.ok(adminFiles.includes(path.join(p2dir, "CLAUDE.md")));

  const repos = (await getJson("/worktrees", f.member)).repos.map((r) => r.repo);
  assert.ok(repos.includes(p1dir) && !repos.includes(p2dir));
  assert.ok((await getJson("/worktrees", f.admin)).repos.map((r) => r.repo).includes(p2dir));
});

test("suggestions drop board tasks and findings when the board is out of scope", async () => {
  const community = require("../lib/community");
  const router = require("../routes/suggestions");
  const seen = [];
  router._setCollect(async (deps) => {
    seen.push(deps || {});
    return { tasks: [], accounts: [], localModels: [], findings: [], learn: [] };
  });
  community.writeConfig({
    provider: "local",
    localPath: p2dir,
    planFile: "plan.md",
    staleHours: 4,
  });
  await get("/suggestions", f.member);
  await get("/suggestions", f.admin);
  router._setCollect(null);
  fs.rmSync(path.join(process.env.AI_COCKPIT_HOME, "community.json"), { force: true });
  assert.deepEqual(seen[0], { tasks: [], findings: [] });
  assert.deepEqual(seen[1], {});
});

test("fix round 1: stampRun takes the origin remote itself; backfill upgrades yerel keys", () => {
  db.prepare(
    "INSERT INTO dashboard_runs (id, mode, cwd, status) VALUES ('stamp-run', 'headless', ?, 'completed')"
  ).run(p1dir);
  users.stampRun("dashboard_runs", "stamp-run", { ownerUserId: f.member.id, cwd: p1dir });
  const key = (t, id) =>
    db.prepare(`SELECT project_key FROM ${t} WHERE id = ?`).get(id).project_key;
  assert.equal(key("dashboard_runs", "stamp-run"), "github.com/acme/p1");

  const local = `yerel:${os.hostname()}:${p1dir}`;
  db.prepare(
    "INSERT INTO dashboard_runs (id, mode, cwd, status, project_key) VALUES ('old-run', 'headless', ?, 'completed', ?)"
  ).run(p1dir, local);
  db.prepare(
    "INSERT INTO flow_runs (id, repo, cwd, flow, flow_json, status, project_key) VALUES ('old-flow', ?, ?, 'demo', '{}', 'done', ?)"
  ).run(p1dir, p1dir, local);
  db.prepare(
    "INSERT INTO sessions (id, name, status, cwd, project_key) VALUES ('old-gone', 'x', 'completed', '/nope/gone', ?)"
  ).run(`yerel:${os.hostname()}:/nope/gone`);
  db.prepare(
    "INSERT INTO sessions (id, name, status, cwd, project_key) VALUES ('old-other-host', 'x', 'completed', ?, ?)"
  ).run(p1dir, `yerel:other-host:${p1dir}`);
  require("../db").backfillRemoteKeys();
  assert.equal(key("dashboard_runs", "old-run"), "github.com/acme/p1");
  assert.equal(key("flow_runs", "old-flow"), "github.com/acme/p1");
  assert.equal(key("sessions", "old-gone"), `yerel:${os.hostname()}:/nope/gone`);
  assert.equal(key("sessions", "old-other-host"), `yerel:other-host:${p1dir}`);
});

test("fix round 1: review decisions are admin/lead only", async () => {
  const decide = (u) =>
    send("POST", "/community/tasks/1/review/decision", u, { decision: "approve" });
  assert.equal((await decide(f.member)).status, 403);
  assert.notEqual((await decide(f.admin)).status, 403);
});

test("fix round 1: run history and decisions apply scope before the limit", async () => {
  for (let i = 0; i < 3; i++)
    db.prepare(
      `INSERT INTO dashboard_runs (id, mode, cwd, status, project_key, started_at)
       VALUES (?, 'headless', ?, 'completed', 'github.com/acme/p2', '2999-01-01T00:00:0${i}Z')`
    ).run(`p2-new-${i}`, p2dir);
  const hist = (await getJson("/run/history?limit=2", f.member)).items;
  assert.equal(hist.length, 2);
  assert.ok(hist.every((r) => r.project_key === "github.com/acme/p1"));

  const ask = (runId, cwd, n) =>
    runQuestions.register(runId, {
      toolUseId: `lim-${runId}-${n}`,
      questions: [{ question: `Limit ${n}?`, options: [{ label: "a" }] }],
      cwd,
    });
  ask(f.p1Run, p1dir, 0);
  for (let n = 1; n <= 3; n++) ask(f.p2Run, p2dir, n);
  const d = (await getJson("/decisions?limit=1", f.member)).decisions;
  assert.equal(d.length, 1);
  assert.equal(d[0].project, workRepo(p1dir));
});

test("fix round 1: resume, message, stop and flow controls need scope and ownership", async () => {
  const start = (sid) =>
    send("POST", "/run", f.member, { prompt: "hi", cwd: p1dir, resumeSessionId: sid });
  assert.equal((await start(f.p2Session)).status, 404);
  assert.equal((await start("no-such-session")).status, 404);

  const msg = await send("POST", `/run/${f.p1RunOther}/message`, f.member, { text: "x" });
  assert.equal(msg.status, 403);
  assert.equal((await send("DELETE", `/run/${f.p1RunOther}`, f.member)).status, 403);
  // own run passes ownership; no live handle, so the spawner answers 404
  assert.equal((await send("DELETE", `/run/${f.p1Run}`, f.member)).status, 404);

  for (const op of ["retry", "restart", "stop"]) {
    const r = await send("POST", `/flows/${f.p1FlowOther}/${op}`, f.member, { step: "a" });
    assert.equal(r.status, 403, op);
  }
  assert.equal((await send("POST", `/flows/${f.p1Flow}/stop`, f.member, {})).status, 200);
  assert.equal(typeof (await getJson("/run", f.member)).activeCount, "number");
});

test("fix round 1: memory map checks cwds on disk and scopes read counts", async () => {
  // A session keyed P1 whose cwd points into P2 must not expose P2 files.
  db.prepare(
    "INSERT INTO sessions (id, name, status, cwd, project_key) VALUES ('p1-key-p2-cwd', 'x', 'completed', ?, 'github.com/acme/p1')"
  ).run(p2dir);
  const p1File = path.join(p1dir, "CLAUDE.md");
  db.prepare(
    "INSERT INTO events (session_id, event_type, tool_name, data, created_at) VALUES (?, 'PreToolUse', 'Read', ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))"
  ).run(f.p2Session, JSON.stringify({ tool_input: { file_path: p1File } }));
  const mm = await getJson("/memory-map", f.member);
  assert.ok(!mm.files.some((x) => x.path.startsWith(p2dir)));
  assert.equal(mm.files.find((x) => x.path === p1File).reads, 0);
  const am = await getJson("/memory-map", f.admin);
  assert.equal(am.files.find((x) => x.path === p1File).reads, 1);
});

test("429 concurrency response lists only runs the caller can see", async () => {
  const claudeRuns = require("../lib/run-spawner");
  const { listRuns, getMaxConcurrent } = claudeRuns;
  claudeRuns.listRuns = () => [
    { id: f.p1Run, status: "running" },
    { id: f.p2Run, status: "running" },
  ];
  claudeRuns.getMaxConcurrent = () => 0;
  try {
    for (const model of [undefined, "auto"]) {
      const res = await send("POST", "/run", f.member, { prompt: "hi", cwd: p1dir, model });
      assert.equal(res.status, 429, String(model));
      const ids = (await res.json()).running.map((r) => r.id);
      assert.ok(ids.includes(f.p1Run), String(model));
      assert.ok(!ids.includes(f.p2Run), String(model));
    }
  } finally {
    claudeRuns.listRuns = listRuns;
    claudeRuns.getMaxConcurrent = getMaxConcurrent;
  }
});
