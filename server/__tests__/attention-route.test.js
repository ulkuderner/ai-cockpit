/**
 * @file attention-route.test.js
 * @description Route tests for GET /api/agents/attention: the cross-session "waiting on you" queue
 * (agents blocked on input, reusing the awaiting_input_since flag, plus recently failed agents).
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const express = require("express");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "attention-route-"));
process.env.CLAUDE_HOME = path.join(root, "claude");
process.env.DASHBOARD_CODEX_HOME = path.join(root, "codex");
process.env.DASHBOARD_DATA_DIR = path.join(root, "data");
process.env.DASHBOARD_DB_PATH = path.join(root, "test.db");
process.env.AI_COCKPIT_HOME = path.join(root, "cockpit");
const { db } = require("../db");
const agentsRouter = require("../routes/agents");
const { SYSTEM_USER } = require("../lib/auth");

let server;
let base;
const now = Date.now();
const iso = (offsetMs) => new Date(now + offsetMs).toISOString();

before(async () => {
  const s = db.prepare("INSERT INTO sessions (id, name, status, started_at) VALUES (?,?,?,?)");
  s.run("s1", "Alpha", "active", iso(-3600e3));
  s.run("s2", "Beta", "completed", iso(-3600e3));
  const ag = db.prepare(
    `INSERT INTO agents (id, session_id, name, type, status, started_at, ended_at,
       awaiting_input_since, awaiting_reason) VALUES (?,?,?,?,?,?,?,?,?)`
  );
  // Blocked on a permission prompt: in the queue.
  ag.run("ask", "s1", "Main", "main", "waiting", iso(-600e3), null, iso(-60e3), "notification");
  // Turn finished, result unseen: in the queue.
  ag.run("done", "s1", "Helper", "subagent", "working", iso(-500e3), null, iso(-30e3), "stop");
  // Stale flag on a completed agent is ignored (same rule as isAgentAwaitingInput).
  ag.run("stale", "s2", "Old", "main", "completed", iso(-900e3), iso(-800e3), iso(-850e3), "stop");
  // Recent failure: in the queue.
  ag.run("boom", "s2", "Explorer", "subagent", "error", iso(-400e3), iso(-300e3), null, null);
  // Failure outside the window: not in the queue.
  ag.run("old-err", "s2", "Ancient", "subagent", "error", iso(-90e6), iso(-89e6), null, null);
  // Plain working agent: not in the queue.
  ag.run("busy", "s1", "Busy", "subagent", "working", iso(-100e3), null, null, null);

  const app = express();
  app.use((req, _res, next) => ((req.user = SYSTEM_USER), next()));
  app.use("/api/agents", agentsRouter);
  await new Promise((r) => (server = app.listen(0, "127.0.0.1", r)));
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => {
  server.close();
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

test("GET /agents/attention lists awaiting and recently failed agents, newest first", async () => {
  const res = await fetch(`${base}/agents/attention`);
  assert.equal(res.status, 200);
  const b = await res.json();
  assert.equal(b.hours, 24);
  assert.equal(b.count, 3);
  assert.deepEqual(
    b.items.map((i) => [i.id, i.kind, i.reason]),
    [
      ["done", "awaiting", "stop"],
      ["ask", "awaiting", "notification"],
      ["boom", "error", null],
    ]
  );
  const ask = b.items.find((i) => i.id === "ask");
  assert.equal(ask.session_id, "s1");
  assert.equal(ask.session_name, "Alpha");
  assert.equal(ask.name, "Main");
  assert.ok(ask.since);
});

test("GET /agents/attention widens the error window with hours and clamps bad values", async () => {
  const wide = await (await fetch(`${base}/agents/attention?hours=168`)).json();
  assert.equal(wide.hours, 168);
  assert.ok(wide.items.some((i) => i.id === "old-err"));
  const bad = await (await fetch(`${base}/agents/attention?hours=abc`)).json();
  assert.equal(bad.hours, 24);
  const big = await (await fetch(`${base}/agents/attention?hours=99999`)).json();
  assert.equal(big.hours, 168);
});

test("GET /agents/attention counts every match, not just the 100 it returns", async () => {
  const ag = db.prepare(
    `INSERT INTO agents (id, session_id, name, type, status, started_at, awaiting_input_since,
       awaiting_reason) VALUES (?, 's1', 'Bulk', 'subagent', 'waiting', ?, ?, 'stop')`
  );
  db.transaction(() => {
    for (let i = 0; i < 105; i++) ag.run(`bulk-${i}`, iso(-200e3), iso(-100e3 - i));
  })();
  try {
    const b = await (await fetch(`${base}/agents/attention`)).json();
    assert.equal(b.items.length, 100);
    assert.equal(b.count, 108);
  } finally {
    db.prepare("DELETE FROM agents WHERE id LIKE 'bulk-%'").run();
  }
});
