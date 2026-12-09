/**
 * @file Tests for `ccam headroom`: subcommands hit the Headroom routes, --json prints the route body as is, and no subcommand reuses a global option name.
 * @author Caglar Ulkuderner
 */

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { spawn } = require("node:child_process");
const express = require("express");

const CLI = path.resolve(__dirname, "..", "..", "bin", "ccam.js");
const STATUS = {
  engine: { present: true },
  port6767: "cockpit",
  healthy: true,
  globalRouting: "off",
};
const seen = [];
let server;
let port;
before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    seen.push(`${req.method} ${req.path} ${JSON.stringify(req.body || {})}`);
    next();
  });
  app.get("/api/headroom/status", (req, res) => res.json(STATUS));
  app.post("/api/headroom/routing", (req, res) => res.json({ state: req.body.on ? "on" : "off" }));
  app.get("/api/headroom/savings", (req, res) => res.json({ available: false }));
  await new Promise((r) => (server = app.listen(0, "127.0.0.1", r)));
  port = server.address().port;
});
after(() => server.close());

const ccam = (...args) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      env: { ...process.env, DASHBOARD_PORT: String(port), CCAM_URL: "" },
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.on("close", (code) => resolve({ code, out }));
  });

test("headroom status --json prints the route body", async () => {
  const r = await ccam("headroom", "status", "--json");
  assert.equal(r.code, 0);
  assert.deepEqual(JSON.parse(r.out), STATUS);
});

test("headroom routing on needs --yes and then sends confirm", async () => {
  const no = await ccam("headroom", "routing", "on", "--json");
  assert.notEqual(no.code, 0);
  const yes = await ccam("headroom", "routing", "on", "--yes", "--json");
  assert.equal(yes.code, 0);
  assert.ok(seen.includes('POST /api/headroom/routing {"on":true,"confirm":true}'));
});

test("subcommands never reuse global option names", () => {
  const { buildProgram } = require("../../cli/index");
  const hr = buildProgram().commands.find((c) => c.name() === "headroom");
  assert.ok(hr, "headroom command registered");
  const names = ["status", "start", "stop", "routing", "savings", "learn", "addons"];
  assert.deepEqual(hr.commands.map((c) => c.name()).sort(), [...names].sort());
  const reserved = ["--json", "--format", "--server", "--token", "--no-color"];
  for (const sub of hr.commands)
    for (const o of sub.options) assert.ok(!reserved.includes(o.long), `${sub.name()} ${o.long}`);
});
