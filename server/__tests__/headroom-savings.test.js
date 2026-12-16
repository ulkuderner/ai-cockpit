/**
 * @file Tests for Headroom savings: exact per-flow-run savings from the /p/<tag> project bucket, and daily lifetime snapshots.
 * @author Caglar Ulkuderner
 */

const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "hr-savings-"));
process.env.CLAUDE_HOME = path.join(root, "claude");
process.env.DASHBOARD_CODEX_HOME = path.join(root, "codex");
process.env.DASHBOARD_DATA_DIR = path.join(root, "data");
process.env.DASHBOARD_DB_PATH = path.join(root, "test.db");
process.env.AI_COCKPIT_HOME = path.join(root, "cockpit");
const { db } = require("../db");
const savings = require("../lib/headroom/savings");
after(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const stats = (projects = {}, lifetime = {}) => ({
  summary: {},
  persistent_savings: {
    lifetime: {
      requests: 10,
      tokens_saved: 1000,
      compression_savings_usd: 1.5,
      cache_savings_usd: 2,
      output_savings_usd: 0.1,
      ...lifetime,
    },
    projects,
  },
});

test("runTag is stable per flow run", () => {
  assert.equal(savings.runTag("abc"), "akis-abc");
});

test("runSavings reads the run's own project bucket, null when absent", () => {
  const s = stats({ "akis-7": { tokens_saved: 420, compression_savings_usd: 0.25 } });
  assert.deepEqual(savings.runSavings(s, "akis-7"), { tokens: 420, usd: 0.25 });
  assert.equal(savings.runSavings(s, "akis-8"), null);
  assert.equal(savings.runSavings(null, "akis-7"), null);
});

test("recordDaily upserts one cumulative row per day", () => {
  savings.recordDaily(db, stats(), "2026-12-08");
  savings.recordDaily(
    db,
    stats({}, { tokens_saved: 1500, compression_savings_usd: 2 }),
    "2026-12-09"
  );
  savings.recordDaily(
    db,
    stats({}, { tokens_saved: 1800, compression_savings_usd: 2.5 }),
    "2026-12-09"
  );
  const rows = savings.dailyRows(db, 30);
  assert.equal(rows.length, 2);
  assert.equal(rows[1].tokens_saved, 1800);
});

test("dailyDeltas turns cumulative rows into per-day gains, never negative", () => {
  const d = savings.dailyDeltas([
    {
      date: "2026-12-07",
      tokens_saved: 100,
      compression_usd: 1,
      cache_usd: 0,
      output_usd: 0,
      requests: 1,
    },
    {
      date: "2026-12-08",
      tokens_saved: 300,
      compression_usd: 1.5,
      cache_usd: 1,
      output_usd: 0,
      requests: 4,
    },
    {
      date: "2026-12-09",
      tokens_saved: 50,
      compression_usd: 0.2,
      cache_usd: 0,
      output_usd: 0,
      requests: 1,
    }, // engine reset
  ]);
  assert.deepEqual(d[0], { date: "2026-12-08", tokens: 200, usd: 1.5, requests: 3 });
  assert.deepEqual(d[1], { date: "2026-12-09", tokens: 0, usd: 0, requests: 0 });
});

test("recordRun stores the run's savings on flow_runs and survives a down proxy", async () => {
  db.prepare(
    "INSERT INTO flow_runs (id, repo, cwd, flow, flow_json, status) VALUES ('r1','/r','/r','f','{}','done')"
  ).run();
  await savings.recordRun(db, "r1", { fetchStats: async () => null });
  assert.equal(
    db.prepare("SELECT headroom_saved_usd FROM flow_runs WHERE id='r1'").get().headroom_saved_usd,
    null
  );
  await savings.recordRun(db, "r1", {
    fetchStats: async () =>
      stats({ "akis-r1": { tokens_saved: 9, compression_savings_usd: 0.03 } }),
  });
  const row = db
    .prepare("SELECT headroom_saved_usd, headroom_saved_tokens FROM flow_runs WHERE id='r1'")
    .get();
  assert.deepEqual({ ...row }, { headroom_saved_usd: 0.03, headroom_saved_tokens: 9 });
});

test("project labels: OpenCode root-commit ids, path-hash suffixes, short fallback", () => {
  const oc = { ef54a67e9c9a389d1e5b3d46f1b6762af3c20fdc: "/Users/u/demo-app" };
  assert.equal(savings.projectLabel("ef54a67e9c9a389d1e5b3d46f1b6762af3c20fdc", oc), "demo-app");
  assert.equal(savings.projectLabel("demo-app-grok-7e9943e858483f78", oc), "demo-app-grok");
  assert.equal(savings.projectLabel("89778248b4f52ec88752eacdc5591f6cba77b47b", oc), "89778248");
  assert.equal(savings.projectLabel("global", oc), "global");
  assert.equal(savings.projectLabel("akis-12", oc), "akis-12");
});

test("summarize labels byProject rows and keeps the raw key", () => {
  const s = savings.summarize(
    { persistent_savings: { projects: { "sample-c1f46b09721568c3": { tokens_saved: 5 } } } },
    {}
  );
  assert.deepEqual(
    { name: s.byProject[0].name, label: s.byProject[0].label },
    { name: "sample-c1f46b09721568c3", label: "sample" }
  );
});
