/**
 * @file Tests for the model accounts registry and its routes: subscriptions never join pools, only env var names are stored.
 * @author Caglar Ulkuderner
 */

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { once } = require("node:events");
const express = require("express");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccam-model-registry-"));
process.env.AI_COCKPIT_HOME = root;
const modelsFile = path.join(root, "models.json");
const reg = require("../lib/model-registry");

let server;
let base;
before(async () => {
  reg._setSubscriptionsSource(() => ({ items: [{ provider: "claude", name: "Claude Code" }] }));
  const app = express();
  app.use(express.json());
  app.use("/api/models", require("../routes/models"));
  server = http.createServer(app).listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${server.address().port}/api/models`;
});
after(() => {
  reg._setSubscriptionsSource(null);
  server.close();
  fs.rmSync(root, { recursive: true, force: true });
});

test("subscription accounts are listed, tagged and cannot join a pool", () => {
  const sub = reg.listAccounts().find((a) => a.type === "subscription");
  assert.equal(sub.id, "sub:claude");
  assert.equal(sub.limit_source, "claude-limits");
  assert.equal(sub.pool, false);
  assert.equal(sub.scope, "this-machine-own-tool");
  assert.throws(
    () => reg.setPool(sub.id, true),
    (e) => e.status === 400
  );
  assert.throws(
    () => reg.removeAccount(sub.id),
    (e) => e.status === 400
  );
});

test("subscriptions source failure yields no subscription rows", () => {
  reg._setSubscriptionsSource(() => {
    throw new Error("boom");
  });
  assert.deepEqual(
    reg.listAccounts().filter((a) => a.type === "subscription"),
    []
  );
  reg._setSubscriptionsSource(() => ({ items: [{ provider: "claude", name: "Claude Code" }] }));
});

test("api key accounts store the env var name, never a value", () => {
  const a = reg.addAccount({
    provider: "openrouter",
    account: "sirket",
    type: "api_key",
    key_env: "OPENROUTER_API_KEY",
  });
  assert.equal(a.key_env, "OPENROUTER_API_KEY");
  assert.ok(!fs.readFileSync(modelsFile, "utf8").includes("sk-"));
  const bad = (x) =>
    assert.throws(
      () => reg.addAccount({ provider: "x", account: "y", ...x }),
      (e) => e.status === 400
    );
  bad({ type: "api_key", key_env: "sk-abc123" });
  for (const f of ["key", "token", "api_key", "apiKey", "secret", "password"])
    bad({ type: "api_key", key_env: "A_KEY", [f]: "t" });
  bad({ type: "subscription" });
  bad({ type: "local", base_url: "ftp://x" });
  assert.equal(reg.setPool(a.id, true).pool, true);
  assert.equal(reg.listAccounts().find((x) => x.id === a.id).pool, true);
  reg.removeAccount(a.id);
});

test("writes preserve other top-level keys", () => {
  reg.writeStore({ ...reg.readStore(), labels: { r: 1 } });
  reg.addAccount({
    provider: "ollama",
    account: "yerel",
    type: "local",
    base_url: "http://127.0.0.1:11434",
  });
  assert.deepEqual(reg.readStore().labels, { r: 1 });
  assert.equal(fs.statSync(modelsFile).mode & 0o777, 0o600);
  fs.writeFileSync(modelsFile, "{corrupt");
  assert.deepEqual(reg.readStore(), {});
});

const post = (body) =>
  fetch(`${base}/accounts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

test("routes: subscription and secret fields give 400, GET never leaks a value", async () => {
  let r = await post({ provider: "a", account: "b", type: "subscription" });
  assert.equal(r.status, 400);
  assert.equal((await r.json()).error.code, "EBADREQUEST");
  r = await post({
    provider: "a",
    account: "b",
    type: "api_key",
    key_env: "A_KEY",
    token: "sk-secret-value",
  });
  assert.equal(r.status, 400);
  r = await post({ provider: "a", account: "b", type: "api_key", key_env: "A_KEY" });
  assert.equal(r.status, 200);
  const text = await (await fetch(`${base}/accounts`)).text();
  assert.ok(!text.includes("sk-secret-value"));
  assert.ok(text.includes("A_KEY"));
  const sub = JSON.parse(text).find((a) => a.type === "subscription");
  r = await fetch(`${base}/accounts/${sub.id}/pool`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pool: true }),
  });
  assert.equal(r.status, 400);
  r = await fetch(`${base}/accounts`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://evil.example" },
    body: "{}",
  });
  assert.equal(r.status, 403);
});

test("api key accounts keep a valid base_url and refuse a bad one", () => {
  const reg = require("../lib/model-registry");
  const a = reg.addAccount({
    provider: "openrouter",
    account: "b",
    type: "api_key",
    key_env: "OPENROUTER_API_KEY",
    base_url: "https://openrouter.ai/api/v1",
  });
  assert.equal(a.base_url, "https://openrouter.ai/api/v1");
  assert.throws(
    () =>
      reg.addAccount({
        provider: "x",
        account: "y",
        type: "api_key",
        key_env: "A_KEY",
        base_url: "file:///etc",
      }),
    (e) => e.status === 400
  );
});
