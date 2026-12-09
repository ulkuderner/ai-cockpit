/**
 * @file Tests for the Headroom core: settings file, status probe and per-run routing env.
 * @author Caglar Ulkuderner
 */

const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

let home;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "hr-core-"));
  process.env.AI_COCKPIT_HOME = home;
  // Global routing reads these; keep the real ~/.claude and ~/.codex out of the test.
  process.env.CLAUDE_HOME = path.join(home, "claude");
  process.env.DASHBOARD_CODEX_HOME = path.join(home, "codex");
  delete process.env.HEADROOM_PYTHON;
});

const config = require("../lib/headroom/config");
const status = require("../lib/headroom/status");
const { routeEnv } = require("../lib/headroom/route-env");

test("config.read returns defaults when no file exists", () => {
  assert.deepEqual(config.read(), {
    enabled: true,
    autoStart: true,
    globalRouting: false,
    learnAfterFlow: true,
    learnModel: null,
    python: null,
  });
});

test("config.write persists known keys and rejects wrong types", () => {
  config.write({ learnModel: "ollama/qwen3", enabled: false });
  assert.equal(config.read().learnModel, "ollama/qwen3");
  assert.equal(config.read().enabled, false);
  assert.throws(() => config.write({ enabled: "yes" }), /enabled/);
  assert.throws(() => config.write({ nope: 1 }), /nope/);
});

test("config.pythonPath prefers setting, then HEADROOM_PYTHON, then the app runtime", () => {
  assert.match(
    config.pythonPath(config.read()),
    /Headroom\/headroom\/runtime\/venv\/bin\/python3$/
  );
  process.env.HEADROOM_PYTHON = "/env/python";
  assert.equal(config.pythonPath(config.read()), "/env/python");
  assert.equal(config.pythonPath({ ...config.read(), python: "/cfg/python" }), "/cfg/python");
});

const trusted = async () => "cockpit";

test("routeEnv returns the proxy url for claude when healthy", async () => {
  assert.deepEqual(await routeEnv("claude", { health: async () => true, owner: trusted }), {
    ANTHROPIC_BASE_URL: "http://127.0.0.1:6767",
  });
});

test("routeEnv returns {} when unhealthy, disabled, or for unknown agents", async () => {
  assert.deepEqual(await routeEnv("claude", { health: async () => false, owner: trusted }), {});
  assert.deepEqual(await routeEnv("opencode", { health: async () => true, owner: trusted }), {});
  config.write({ enabled: false });
  assert.deepEqual(await routeEnv("claude", { health: async () => true, owner: trusted }), {});
});

test("routeEnv never routes to an unknown listener on 6767, even if it looks healthy", async () => {
  assert.deepEqual(
    await routeEnv("claude", { health: async () => true, owner: async () => "other" }),
    {}
  );
  assert.deepEqual(
    await routeEnv("claude", { health: async () => true, owner: async () => "free" }),
    {}
  );
});

test("routeEnv routes to the Headroom.app proxy", async () => {
  assert.deepEqual(
    await routeEnv("claude", { health: async () => true, owner: async () => "headroom-app" }),
    { ANTHROPIC_BASE_URL: "http://127.0.0.1:6767" }
  );
});

test("classifyOwner trusts the cockpit agent pid or a signature-verified Headroom.app only", () => {
  assert.equal(status.classifyOwner([42], 42, false), "cockpit");
  assert.equal(status.classifyOwner([7], null, true), "headroom-app");
  assert.equal(status.classifyOwner([7], null, false), "other");
  assert.equal(status.classifyOwner([42, 7], 42, false), "other"); // a second, unknown listener
  assert.equal(status.classifyOwner([], null, false), "free");
});

test("APP_REQUIREMENT pins Headroom's bundle id and team id", () => {
  assert.match(status.APP_REQUIREMENT, /identifier "com\.extraheadroom\.headroom"/);
  assert.match(status.APP_REQUIREMENT, /leaf\[subject\.OU\] = "ZA6LNF9PF9"/);
});

const rejecting = async () => {
  throw new Error("ECONNREFUSED");
};

test("an engine whose CLI does not import counts as missing (no crash-looping agent)", async () => {
  const s = await status.get({
    exists: () => true,
    version: async () => null,
    fetchImpl: rejecting,
    probePort: async () => "free",
  });
  assert.equal(s.engine.present, false);
});

test("status reports a missing engine without throwing", async () => {
  const s = await status.get({
    exists: () => false,
    fetchImpl: rejecting,
    probePort: async () => "free",
  });
  assert.equal(s.engine.present, false);
  assert.equal(s.engine.version, null);
  assert.equal(s.healthy, false);
  assert.equal(s.port6767, "free");
  assert.equal(s.legacy8787, false);
  assert.equal(s.globalRouting, "off");
});

test("status passes through the port owner and health", async () => {
  const ok = async () => ({ ok: true, json: async () => ({ summary: {} }) });
  const s = await status.get({
    exists: () => true,
    version: async () => "0.45.0",
    fetchImpl: ok,
    probePort: async (port) => (port === 6767 ? "other" : "other"),
  });
  assert.equal(s.engine.version, "0.45.0");
  assert.equal(s.port6767, "other");
  assert.equal(s.healthy, true);
  assert.equal(s.legacy8787, true);
});

test("health is false for a non-headroom JSON answer", async () => {
  const notHeadroom = async () => ({ ok: true, json: async () => ({ hello: 1 }) });
  assert.equal(await status.health({ fetchImpl: notHeadroom }), false);
});
