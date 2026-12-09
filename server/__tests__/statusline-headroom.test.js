/**
 * @file Tests the statusline's Headroom segment: shown when /stats answers, absent and fast when the proxy is down.
 * @author Caglar Ulkuderner
 */

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const SCRIPT = path.join(__dirname, "..", "..", "statusline", "statusline.py");
const INPUT = JSON.stringify({ model: { display_name: "Opus" } });
let server;
let url;
before(async () => {
  server = http.createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ summary: { cost: { total_saved_usd: 3.456 } } }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${server.address().port}/stats`;
});
after(() => server.close());

const run = (statsUrl) =>
  spawnSync("python3", [SCRIPT], {
    input: INPUT,
    encoding: "utf8",
    env: { ...process.env, HEADROOM_STATS_URL: statsUrl },
  });

test("shows the Headroom saving when the proxy answers", async () => {
  // spawnSync blocks the loop, so the in-process server could not answer: run it async instead.
  const { spawn } = require("node:child_process");
  const out = await new Promise((resolve) => {
    const p = spawn("python3", [SCRIPT], { env: { ...process.env, HEADROOM_STATS_URL: url } });
    let s = "";
    p.stdout.on("data", (d) => (s += d));
    p.on("close", () => resolve(s));
    p.stdin.end(INPUT);
  });
  assert.match(out, /↓\$3\.46/);
});

test("omits the segment and stays under a second when the proxy is down", () => {
  const t0 = Date.now();
  const r = run("http://127.0.0.1:9/stats");
  assert.equal(r.status, 0);
  assert.doesNotMatch(r.stdout, /↓\$/);
  assert.match(r.stdout, /Opus/);
  assert.ok(Date.now() - t0 < 1000);
});
