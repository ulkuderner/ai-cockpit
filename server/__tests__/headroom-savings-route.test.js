/**
 * @file Tests for the Headroom savings, activity, output-savings and audit-reads routes (numbers only, safe when the proxy or engine is missing).
 * @author Caglar Ulkuderner
 */

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const express = require("express");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "hr-sroute-"));
process.env.CLAUDE_HOME = path.join(root, "claude");
process.env.DASHBOARD_CODEX_HOME = path.join(root, "codex");
process.env.DASHBOARD_DATA_DIR = path.join(root, "data");
process.env.DASHBOARD_DB_PATH = path.join(root, "test.db");
process.env.AI_COCKPIT_HOME = path.join(root, "cockpit");
const { db } = require("../db");
const router = require("../routes/headroom");

const STATS = {
  summary: {
    cost: {
      total_saved_usd: 3.5,
      measured_saved_usd: 3,
      projected_saved_usd: 0.5,
      savings_pct: 12.5,
      breakdown: { cache_savings_usd: 1, compression_savings_usd: 2, tool_search_savings_usd: 0.5 },
    },
    compression: { total_tokens_saved_all_layers: 9000 },
  },
  agent_usage: {
    agents: [
      { agent: "anthropic", label: "Claude", requests: 5, tokens_saved: 900, savings_percent: 10 },
    ],
  },
  persistent_savings: {
    lifetime: { requests: 50, tokens_saved: 70000, compression_savings_usd: 9 },
    projects: { "akis-1": { requests: 2, tokens_saved: 40, compression_savings_usd: 0.1 } },
  },
  recent_requests: [
    {
      timestamp: "2026-12-09T10:00:00Z",
      provider: "anthropic",
      model: "claude-opus-5-5",
      input_tokens_original: 1000,
      input_tokens_optimized: 600,
      tokens_saved: 400,
      savings_percent: 40,
      cache_hit: false,
      transforms_applied: ["smart_crusher"],
      tags: { cwd: "/secret/path" },
      request_messages: [{ role: "user", content: "gizli istem" }],
    },
  ],
};

let server;
let base;
before(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api/headroom", router);
  await new Promise((r) => (server = app.listen(0, "127.0.0.1", r)));
  base = `http://127.0.0.1:${server.address().port}/api/headroom`;
});
after(() => {
  server.close();
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});
const get = async (p) => (await fetch(`${base}${p}`)).json();

test("GET /savings maps /stats into totals, breakdown, agents and projects", async () => {
  router._set({ fetchStats: async () => STATS });
  const b = await get("/savings?range=7d");
  assert.equal(b.available, true);
  assert.deepEqual(b.totals, {
    usd: 3.5,
    measuredUsd: 3,
    projectedUsd: 0.5,
    pct: 12.5,
    tokens: 9000,
  });
  assert.deepEqual(b.lifetime, { usd: 9, tokens: 70000, requests: 50 });
  assert.deepEqual(b.breakdown, { cache: 1, compression: 2, toolSearch: 0.5 });
  assert.deepEqual(b.byAgent, [
    { agent: "anthropic", label: "Claude", requests: 5, tokens: 900, pct: 10 },
  ]);
  assert.deepEqual(b.byProject, [
    { name: "akis-1", label: "akis-1", requests: 2, tokens: 40, usd: 0.1 },
  ]);
  assert.ok(Array.isArray(b.daily));
});

test("GET /savings is 200 with available:false when the proxy is down", async () => {
  router._set({ fetchStats: async () => null });
  const res = await fetch(`${base}/savings`);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).available, false);
});

test("GET /activity returns whitelisted numbers only, never prompt text or paths", async () => {
  router._set({ fetchStats: async () => STATS });
  const b = await get("/activity");
  assert.deepEqual(b.requests[0], {
    at: "2026-12-09T10:00:00Z",
    provider: "anthropic",
    model: "claude-opus-5-5",
    before: 1000,
    after: 600,
    saved: 400,
    pct: 40,
    cacheHit: false,
    transforms: ["smart_crusher"],
  });
  assert.ok(!JSON.stringify(b).includes("gizli"));
  assert.ok(!JSON.stringify(b).includes("/secret"));
});

test("GET /audit-reads and /output-savings report the engine missing", async () => {
  router._set({ cli: async () => ({ available: false }) });
  assert.deepEqual(await get("/audit-reads"), { available: false });
  assert.deepEqual(await get("/output-savings"), { available: false });
});

test("GET /audit-reads runs the engine CLI with --format json", async () => {
  const seen = [];
  router._set({
    cli: async (args) => {
      seen.push(args);
      return { available: true, stdout: '{"total_bytes": 5}' };
    },
  });
  const b = await get("/audit-reads");
  assert.deepEqual(seen[0], ["audit-reads", "--format", "json"]);
  assert.deepEqual(b, { available: true, report: { total_bytes: 5 } });
});

test("GET /audit-reads passes numbers only, never paths or raw errors", async () => {
  router._set({
    cli: async () => ({
      available: true,
      stdout: JSON.stringify({
        read_calls: 3,
        top_file: "/secret/a.js",
        class_bytes: { "source code": 10, other: "/secret/b" },
        files: [{ path: "/secret/c" }],
      }),
    }),
  });
  const b = await get("/audit-reads");
  assert.deepEqual(b, {
    available: true,
    report: { read_calls: 3, class_bytes: { "source code": 10 } },
  });
  router._set({ cli: async () => ({ available: true, error: "Command failed: /Users/x/secret" }) });
  assert.deepEqual(await get("/audit-reads"), { available: true, error: "failed" });
});
