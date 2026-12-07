/**
 * @file Tests for the /api/ccr routes: confirm and same-origin gates, the label-filtered config preview, the sqlite refusal, and that a written config.json names key variables but never holds a key value.
 * @author Caglar Ulkuderner
 */

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccr-route-"));
const prev = {
  AI_COCKPIT_HOME: process.env.AI_COCKPIT_HOME,
  CCR_HOME: process.env.CCR_HOME,
  HOME: process.env.HOME,
};
process.env.AI_COCKPIT_HOME = path.join(root, "home");
process.env.CCR_HOME = path.join(root, "ccr");
process.env.HOME = path.join(root, "userhome");
fs.mkdirSync(process.env.HOME, { recursive: true });

const express = require("express");
const registry = require("../lib/model-registry");
const repoLabel = require("../lib/repo-label");
const c = require("../lib/community");
const { ccr } = require("../routes/models");

const KEY = "sk-ccrroutetest-0123456789abcdefghij";
const repo = path.join(root, "repo");
let server;
let base;

before(async () => {
  registry._setSubscriptionsSource(() => ({ items: [] }));
  process.env.CCR_ROUTE_TEST_KEY = KEY;
  registry.addAccount({
    type: "api_key",
    provider: "openrouter",
    account: "test",
    key_env: "CCR_ROUTE_TEST_KEY",
    base_url: "https://openrouter.ai/api/v1",
  });
  fs.mkdirSync(repo);
  await c._git(repo, ["init", "-q", "-b", "main"]);
  repoLabel.setLabel(repo, "cloud-ok");
  server = express().use(express.json()).use("/api/ccr", ccr).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}/api/ccr`;
});

after(() => {
  server.close();
  registry._setSubscriptionsSource(null);
  delete process.env.CCR_ROUTE_TEST_KEY;
  for (const [k, v] of Object.entries(prev)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(root, { recursive: true, force: true });
});

const post = (url, body, headers = {}) =>
  fetch(`${base}${url}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
const configFile = () => path.join(process.env.CCR_HOME, "config.json");
const sqlite = () => path.join(process.env.CCR_HOME, "config.sqlite");

test("install and config refuse without confirm: true, and nothing is written", async () => {
  assert.equal((await post("/install", {})).status, 400);
  assert.equal((await post("/install", { confirm: "yes" })).status, 400);
  assert.equal((await post("/config", { cwd: repo })).status, 400);
  assert.equal(fs.existsSync(configFile()), false);
});

test("a cross-origin request is refused before anything runs", async () => {
  const evil = { origin: "https://evil.example" };
  assert.equal((await post("/config", { cwd: repo, confirm: true }, evil)).status, 403);
  assert.equal((await post("/config/preview", { cwd: repo }, evil)).status, 403);
  assert.equal(fs.existsSync(configFile()), false);
});

test("a cwd that is not an existing absolute directory gives 400", async () => {
  assert.equal((await post("/config/preview", { cwd: "relative/dir" })).status, 400);
  assert.equal((await post("/config/preview", { cwd: path.join(root, "nope") })).status, 400);
});

test("preview follows the repo label and never shows the key value", async () => {
  const cloud = await post("/config/preview", { cwd: repo });
  assert.equal(cloud.status, 200);
  const text = await cloud.text();
  assert.equal(text.includes(KEY), false);
  const body = JSON.parse(text);
  assert.deepEqual(Object.keys(body).sort(), ["redacted", "skipped", "warnings", "writable"]);
  assert.equal(body.writable, true);
  assert.equal(
    body.skipped.some((s) => s.reason === "yalnız yerel etiket"),
    false
  );
  // No cwd reads as local-only: the cloud account is held back.
  const local = await (await post("/config/preview", {})).json();
  assert.ok(local.skipped.some((s) => s.reason === "yalnız yerel etiket"));
});

test("with ccr's sqlite store present the config is not written", async () => {
  fs.mkdirSync(process.env.CCR_HOME, { recursive: true });
  fs.writeFileSync(sqlite(), "");
  try {
    assert.equal((await (await post("/config/preview", { cwd: repo })).json()).writable, false);
    const res = await post("/config", { cwd: repo, confirm: true });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.written, false);
    assert.equal(body.reason, "sqlite-exists");
    assert.equal(fs.existsSync(configFile()), false);
  } finally {
    fs.rmSync(sqlite(), { force: true });
  }
});

test("confirmed write names the key variable, keeps the value out and is owner-only", async () => {
  const res = await post("/config", { cwd: repo, confirm: true });
  assert.equal(res.status, 200);
  const raw = fs.readFileSync(configFile(), "utf8");
  assert.equal(raw.includes(KEY), false);
  assert.ok(raw.includes("$CCR_ROUTE_TEST_KEY"));
  if (process.platform !== "win32") assert.equal(fs.statSync(configFile()).mode & 0o777, 0o600);
});
