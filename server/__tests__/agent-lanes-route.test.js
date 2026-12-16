/**
 * @file agent-lanes-route.test.js
 * @description Route tests for GET /api/sessions/:id/lanes and GET /api/analytics/tool-latency.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const express = require("express");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "lanes-route-"));
process.env.CLAUDE_HOME = path.join(root, "claude");
process.env.DASHBOARD_CODEX_HOME = path.join(root, "codex");
process.env.DASHBOARD_DATA_DIR = path.join(root, "data");
process.env.DASHBOARD_DB_PATH = path.join(root, "test.db");
process.env.AI_COCKPIT_HOME = path.join(root, "cockpit");
const { db } = require("../db");
const { SYSTEM_USER } = require("../lib/auth");
const sessionsRouter = require("../routes/sessions");
const analyticsRouter = require("../routes/analytics");

let server;
let base;
const now = Date.now();
const iso = (offsetMs) => new Date(now + offsetMs).toISOString();

before(async () => {
  db.prepare("INSERT INTO sessions (id, name, status, started_at) VALUES (?,?,?,?)").run(
    "s1",
    "S1",
    "completed",
    iso(-60000)
  );
  const ag = db.prepare(
    "INSERT INTO agents (id, session_id, name, type, status, started_at, ended_at, parent_agent_id) VALUES (?,?,?,?,?,?,?,?)"
  );
  ag.run("s1-main", "s1", "Main", "main", "completed", iso(-60000), iso(-1000), null);
  ag.run("s1-sub", "s1", "Sub", "subagent", "error", iso(-50000), iso(-40000), "s1-main");
  const ev = db.prepare(
    "INSERT INTO events (session_id, agent_id, event_type, tool_name, summary, data, created_at) VALUES (?,?,?,?,?,?,?)"
  );
  ev.run(
    "s1",
    "s1-sub",
    "PreToolUse",
    "Bash",
    null,
    JSON.stringify({ tool_use_id: "u1" }),
    iso(-48000)
  );
  ev.run(
    "s1",
    "s1-sub",
    "PostToolUse",
    "Bash",
    null,
    JSON.stringify({ tool_use_id: "u1" }),
    iso(-45000)
  );
  ev.run("s1", "s1-sub", "APIError", null, "rate limited", "not json", iso(-44000));
  // Old pair outside a 1h window.
  ev.run(
    "s1",
    "s1-main",
    "PreToolUse",
    "Read",
    null,
    JSON.stringify({ tool_use_id: "old" }),
    iso(-3 * 3600e3)
  );
  ev.run(
    "s1",
    "s1-main",
    "PostToolUse",
    "Read",
    null,
    JSON.stringify({ tool_use_id: "old" }),
    iso(-3 * 3600e3 + 500)
  );

  const app = express();
  app.use((req, _res, next) => ((req.user = SYSTEM_USER), next()));
  app.use("/api/sessions", sessionsRouter);
  app.use("/api/analytics", analyticsRouter);
  await new Promise((r) => (server = app.listen(0, "127.0.0.1", r)));
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => {
  server.close();
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

test("GET /sessions/:id/lanes returns lanes, markers and session latency", async () => {
  const res = await fetch(`${base}/sessions/s1/lanes`);
  assert.equal(res.status, 200);
  const b = await res.json();
  assert.deepEqual(
    b.lanes.map((l) => [l.id, l.depth, l.status]),
    [
      ["s1-main", 0, "completed"],
      ["s1-sub", 1, "error"],
    ]
  );
  const sub = b.lanes[1];
  assert.equal(sub.markers.length, 1);
  assert.equal(sub.markers[0].kind, "error");
  assert.equal(sub.markers[0].summary, "rate limited");
  assert.equal(b.maxParallel, 2);
  const bash = b.latency.find((x) => x.tool === "Bash");
  assert.equal(bash.last, 3000);
});

test("GET /sessions/:id/lanes 404s for an unknown session", async () => {
  const res = await fetch(`${base}/sessions/nope/lanes`);
  assert.equal(res.status, 404);
});

test("GET /analytics/tool-latency honors the hours window", async () => {
  const one = await (await fetch(`${base}/analytics/tool-latency?hours=1`)).json();
  assert.equal(one.hours, 1);
  assert.deepEqual(
    one.tools.map((x) => x.tool),
    ["Bash"]
  );
  const all = await (await fetch(`${base}/analytics/tool-latency?hours=24`)).json();
  assert.deepEqual(all.tools.map((x) => x.tool).sort(), ["Bash", "Read"]);
  // Invalid values fall back to 24 and are clamped.
  const bad = await (await fetch(`${base}/analytics/tool-latency?hours=abc`)).json();
  assert.equal(bad.hours, 24);
  const big = await (await fetch(`${base}/analytics/tool-latency?hours=99999`)).json();
  assert.equal(big.hours, 168);
});
