/**
 * @file Tests for Headroom addons: detection from PATH, Claude MCP servers and plugins, the rtk hook, consented install, and unknown ids.
 * @author Caglar Ulkuderner
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");
const addons = require("../lib/headroom/addons");

const env = {
  which: async (cmd) => (cmd === "rtk" ? "/usr/local/bin/rtk" : null),
  claudeJson: () => ({ mcpServers: { serena: {}, headroom: {} } }),
  plugins: () => ({ plugins: { "ponytail@ponytail": [{}] } }),
  settings: () => ({ hooks: { PreToolUse: [{ hooks: [{ command: "rtk hook claude" }] }] } }),
};

test("list detects binaries, MCP servers and plugins", async () => {
  const r = await addons.list(env);
  const by = Object.fromEntries(r.addons.map((a) => [a.id, a.installed]));
  assert.deepEqual(by, {
    rtk: true,
    markitdown: false,
    serena: true,
    "codebase-memory": false,
    context7: false,
    ponytail: true,
    caveman: false,
    chisle: false,
  });
  assert.equal(r.mcpHeadroom, true);
  assert.equal(r.rtkHook, true);
  assert.ok(r.addons.every((a) => a.source.startsWith("https://github.com/")));
});

test("install without confirm is 428 with the exact commands and runs nothing", async () => {
  const calls = [];
  await assert.rejects(addons.install("caveman", { execImpl: async (c) => calls.push(c) }), (e) => {
    assert.equal(e.status, 428);
    assert.deepEqual(e.body.commands, [
      ["claude", "plugin", "marketplace", "add", "JuliusBrussee/caveman"],
      ["claude", "plugin", "install", "caveman@caveman"],
    ]);
    return true;
  });
  assert.equal(calls.length, 0);
});

test("install with confirm runs each command in order, no shell", async () => {
  const calls = [];
  await addons.install("rtk", { confirm: true, execImpl: async (c) => calls.push(c) });
  assert.deepEqual(calls, [["brew", "install", "rtk"]]);
});

test("unknown id is 404", async () => {
  await assert.rejects(addons.install("nope", { confirm: true }), (e) => e.status === 404);
});

test("routes: install without confirm is 428, unknown id 404, list is 200", async () => {
  const express = require("express");
  const router = require("../routes/headroom");
  const ran = [];
  router._set({ addonExec: async (c) => ran.push(c) });
  const app = express();
  app.use(express.json());
  app.use("/api/headroom", router);
  const server = await new Promise((r) => {
    const s = app.listen(0, "127.0.0.1", () => r(s));
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const post = (id, body) =>
    fetch(`${origin}/api/headroom/addons/${id}/install`, {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify(body),
    });
  const ask = await post("rtk", {});
  const unknown = await post("nope", { confirm: true });
  const list = await fetch(`${origin}/api/headroom/addons`);
  server.close();
  assert.equal(ask.status, 428);
  assert.equal(unknown.status, 404);
  assert.equal(list.status, 200);
  assert.equal(ran.length, 0);
});
