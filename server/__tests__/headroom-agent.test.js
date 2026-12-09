/**
 * @file Tests for the Headroom launchd agent (plist, start/stop guards) and the /api/headroom routes.
 * @author Caglar Ulkuderner
 */

const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const express = require("express");

const home = fs.mkdtempSync(path.join(os.tmpdir(), "hr-agent-"));
process.env.AI_COCKPIT_HOME = path.join(home, ".ai-cockpit");
const agent = require("../lib/headroom/agent");
const router = require("../routes/headroom");

const dir = path.join(home, "LaunchAgents");
const calls = [];
const exec = async (cmd, args) => {
  calls.push([cmd, ...args].join(" "));
  return "";
};
const st =
  (over = {}) =>
  async () => ({
    engine: { path: "/py", version: "0.45.0", present: true },
    port6767: "free",
    healthy: false,
    legacy8787: false,
    globalRouting: "off",
    ...over,
  });
beforeEach(() => {
  calls.length = 0;
  fs.rmSync(dir, { recursive: true, force: true });
});

test("plist keeps the proxy alive with the app's flags and never logs messages", () => {
  const xml = agent.plist({ python: "/py" });
  assert.match(xml, /<key>KeepAlive<\/key>\s*<true\/>/);
  assert.match(xml, /<key>ThrottleInterval<\/key>\s*<integer>30<\/integer>/);
  for (const f of [
    "--no-http2",
    "--no-rate-limit",
    "--learn",
    "--no-memory-tools",
    "--no-memory-context",
  ])
    assert.ok(xml.includes(`<string>${f}</string>`), f);
  assert.ok(xml.includes("<string>6767</string>"));
  assert.ok(xml.includes("<string>/py</string>"));
  assert.ok(!xml.includes("--log-messages"));
});

test("start refuses when another process holds 6767 and does not call launchctl", async () => {
  await assert.rejects(
    agent.start({ confirm: true, exec, status: st({ port6767: "other" }), dir }),
    (e) => e.status === 409 && e.body.reason === "port-busy"
  );
  assert.equal(calls.length, 0);
});

test("start refuses without an engine", async () => {
  await assert.rejects(
    agent.start({ confirm: true, exec, status: st({ engine: { present: false } }), dir }),
    (e) => e.status === 412 && e.body.reason === "engine-missing"
  );
});

test("first start without confirm asks first and writes nothing", async () => {
  await assert.rejects(
    agent.start({ exec, status: st(), dir }),
    (e) =>
      e.status === 428 && e.body.needsConfirm === true && e.body.writes[0] === agent.plistPath(dir)
  );
  assert.equal(fs.existsSync(agent.plistPath(dir)), false);
  assert.equal(calls.length, 0);
});

test("confirmed start writes the plist and bootstraps it; stop boots it out", async () => {
  await agent.start({ confirm: true, exec, status: st(), dir });
  assert.ok(fs.existsSync(agent.plistPath(dir)));
  assert.match(calls[0], /^launchctl bootstrap gui\/\d+ .*net\.ai-cockpit\.headroom\.plist$/);
  await agent.stop({ exec });
  assert.match(calls[1], /^launchctl bootout gui\/\d+\/net\.ai-cockpit\.headroom$/);
});

test("start is a no-op when the cockpit already runs the proxy", async () => {
  await agent.start({ exec, status: st({ port6767: "cockpit" }), dir });
  assert.equal(calls.length, 0);
});

test("autoStart starts only an installed agent on a free port when enabled", async () => {
  assert.equal(await agent.autoStart({ exec, status: st(), dir }), false); // not installed
  await agent.start({ confirm: true, exec, status: st(), dir });
  calls.length = 0;
  assert.equal(
    await agent.autoStart({ exec, status: st({ port6767: "headroom-app" }), dir }),
    false
  );
  assert.equal(await agent.autoStart({ exec, status: st(), dir }), true);
  assert.equal(calls.length, 1);
});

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
  fs.rmSync(home, { recursive: true, force: true });
});

test("GET /status returns the probe result", async () => {
  router._set({ status: st({ healthy: true }) });
  const body = await (await fetch(`${base}/status`)).json();
  assert.equal(body.healthy, true);
  assert.equal(body.installed, false);
});

test("POST /start passes the 428 confirm request through", async () => {
  router._set({
    start: async () => {
      throw Object.assign(new Error("onay"), {
        status: 428,
        body: { needsConfirm: true, writes: ["/x"] },
      });
    },
  });
  const res = await fetch(`${base}/start`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(res.status, 428);
  assert.deepEqual((await res.json()).writes, ["/x"]);
});

test("PATCH /config rejects unknown keys with 400", async () => {
  const res = await fetch(`${base}/config`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ nope: 1 }),
  });
  assert.equal(res.status, 400);
});
