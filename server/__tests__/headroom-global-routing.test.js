/**
 * @file Tests for Headroom global routing: backed-up, fenced, reversible edits of Claude Code and Codex config, conflict refusal, and the dead-proxy revert.
 * @author Caglar Ulkuderner
 */

const { test, beforeEach, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "hr-groute-"));
process.env.CLAUDE_HOME = path.join(root, "claude");
process.env.DASHBOARD_CODEX_HOME = path.join(root, "codex");
process.env.AI_COCKPIT_HOME = path.join(root, "cockpit");
const gr = require("../lib/headroom/global-routing");
after(() => fs.rmSync(root, { recursive: true, force: true }));

const settings = path.join(root, "claude", "settings.json");
const toml = path.join(root, "codex", "config.toml");
const TOML = 'model = "gpt-5.5"\n\n[profiles.fast]\nmodel = "gpt-5.5-mini"\n';
const healthy = async () => true;
const cockpit = async () => "cockpit";

beforeEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(path.join(root, "claude"), { recursive: true });
  fs.mkdirSync(path.join(root, "codex"), { recursive: true });
  fs.writeFileSync(settings, JSON.stringify({ model: "opus", env: { FOO: "1" } }, null, 2));
  fs.writeFileSync(toml, TOML);
});

test("enable needs confirm and lists the files it will change", async () => {
  await assert.rejects(gr.enable({ health: healthy, owner: cockpit }), (e) => {
    assert.equal(e.status, 428);
    assert.deepEqual(
      e.body.writes.map((w) => w.file),
      [settings, toml]
    );
    return true;
  });
  assert.equal(gr.state(), "off");
});

test("enable adds the env key and a fenced top-level codex block, with backups", async () => {
  await gr.enable({ confirm: true, health: healthy, owner: cockpit });
  const s = JSON.parse(fs.readFileSync(settings, "utf8"));
  assert.equal(s.env.ANTHROPIC_BASE_URL, "http://127.0.0.1:6767");
  assert.equal(s.env.FOO, "1");
  const t = fs.readFileSync(toml, "utf8");
  assert.ok(
    t.startsWith('# >>> ai-cockpit:headroom >>>\nopenai_base_url = "http://127.0.0.1:6767/v1"\n')
  );
  assert.equal(gr.state(), "on");
  const baks = [
    ...fs.readdirSync(path.join(root, "claude")),
    ...fs.readdirSync(path.join(root, "codex")),
  ];
  assert.equal(baks.filter((f) => /\.ai-cockpit-.+\.bak$/.test(f)).length, 2);
  assert.ok(fs.existsSync(path.join(root, "cockpit", "headroom-routing.json")));
});

test("disable removes only what enable added; config.toml is byte-identical", async () => {
  await gr.enable({ confirm: true, health: healthy, owner: cockpit });
  await gr.disable();
  const s = JSON.parse(fs.readFileSync(settings, "utf8"));
  assert.deepEqual(s, { model: "opus", env: { FOO: "1" } });
  assert.equal(fs.readFileSync(toml, "utf8"), TOML);
  assert.equal(gr.state(), "off");
});

test("a value already pointing at 6767 is left alone and reads as on", async () => {
  fs.writeFileSync(
    settings,
    JSON.stringify({ env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:6767" } })
  );
  fs.writeFileSync(
    toml,
    '# >>> headroom:codex_cli >>>\nopenai_base_url = "http://127.0.0.1:6767/v1"\n# <<< headroom:codex_cli <<<\n'
  );
  assert.equal(gr.state(), "on");
  const before = [fs.readFileSync(settings, "utf8"), fs.readFileSync(toml, "utf8")];
  await gr.enable({ confirm: true, health: healthy, owner: cockpit });
  await gr.disable();
  assert.deepEqual([fs.readFileSync(settings, "utf8"), fs.readFileSync(toml, "utf8")], before);
});

test("a foreign base URL is a 409 conflict and nothing changes", async () => {
  fs.writeFileSync(settings, JSON.stringify({ env: { ANTHROPIC_BASE_URL: "https://gw.example" } }));
  const before = fs.readFileSync(settings, "utf8");
  assert.equal(gr.state(), "foreign");
  await assert.rejects(
    gr.enable({ confirm: true, health: healthy, owner: cockpit }),
    (e) => e.status === 409
  );
  assert.equal(fs.readFileSync(settings, "utf8"), before);
  assert.equal(fs.readFileSync(toml, "utf8"), TOML);
});

test("enable refuses a dead proxy", async () => {
  await assert.rejects(
    gr.enable({ confirm: true, health: async () => false, owner: cockpit }),
    (e) => e.status === 412
  );
  assert.equal(gr.state(), "off");
});

test("three failed health checks in a row revert and record the event", async () => {
  await gr.enable({ confirm: true, health: healthy, owner: cockpit });
  let ok = false;
  const check = gr.watchdogTick({ health: async () => ok, owner: cockpit });
  await check();
  await check();
  assert.equal(gr.state(), "on");
  await check();
  assert.equal(gr.state(), "off");
  assert.equal(gr.lastEvent().type, "headroom_routing_reverted");
});

test("POST /routing turns routing on with confirm and off again", async () => {
  const express = require("express");
  const router = require("../routes/headroom");
  router._set({ routingHealth: healthy, routingOwner: cockpit });
  const app = express();
  app.use(express.json());
  app.use("/api/headroom", router);
  const server = await new Promise((r) => {
    const s = app.listen(0, "127.0.0.1", () => r(s));
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const post = (body) =>
    fetch(`${origin}/api/headroom/routing`, {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify(body),
    });
  const ask = await post({ on: true });
  const on = await post({ on: true, confirm: true });
  const stateOn = gr.state();
  const off = await post({ on: false });
  server.close();
  assert.equal(ask.status, 428);
  assert.equal(on.status, 200);
  assert.equal(stateOn, "on");
  assert.equal(off.status, 200);
  assert.equal(gr.state(), "off");
});

test("an untrusted listener on 6767 blocks enable and makes the watchdog revert", async () => {
  await assert.rejects(
    gr.enable({ confirm: true, health: healthy, owner: async () => "other" }),
    (e) => e.status === 412 && e.body.reason === "untrusted-owner"
  );
  assert.equal(gr.state(), "off");
  await gr.enable({ confirm: true, health: healthy, owner: cockpit });
  const check = gr.watchdogTick({ health: healthy, owner: async () => "other" });
  await check();
  assert.equal(gr.state(), "off");
});

test("a free port during a proxy restart counts toward the three failures, not an instant revert", async () => {
  await gr.enable({ confirm: true, health: healthy, owner: cockpit });
  const check = gr.watchdogTick({ health: async () => false, owner: async () => "free" });
  await check();
  await check();
  assert.equal(gr.state(), "on");
  await check();
  assert.equal(gr.state(), "off");
});

test("a single-quoted codex openai_base_url is a conflict, not a second key", async () => {
  fs.writeFileSync(toml, "openai_base_url = 'https://example.test/v1'\n" + TOML);
  await assert.rejects(
    gr.enable({ confirm: true, health: healthy, owner: cockpit }),
    (e) => e.status === 409
  );
  assert.equal(fs.readFileSync(toml, "utf8").match(/openai_base_url/g).length, 1);
});

test("if the codex write fails, the claude edit is still recorded and disable undoes it", async () => {
  fs.chmodSync(path.join(root, "codex"), 0o500);
  try {
    await assert.rejects(gr.enable({ confirm: true, health: healthy, owner: cockpit }));
  } finally {
    fs.chmodSync(path.join(root, "codex"), 0o700);
  }
  await gr.disable();
  assert.equal(JSON.parse(fs.readFileSync(settings, "utf8")).env.ANTHROPIC_BASE_URL, undefined);
});

test("a 'free' port that still answers health is an invisible listener and reverts at once", async () => {
  await gr.enable({ confirm: true, health: healthy, owner: cockpit });
  await gr.watchdogTick({ health: healthy, owner: async () => "free" })();
  assert.equal(gr.state(), "off");
});
