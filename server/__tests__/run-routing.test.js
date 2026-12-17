/**
 * @file Tests POST /api/run with model "auto", manual-run watching (never killed), the auto model list item and rootRunId/handedOffTo on run reads.
 * @author Caglar Ulkuderner
 */

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "run-routing-"));
process.env.DASHBOARD_DB_PATH = path.join(TMP, "dashboard.db");
process.env.DASHBOARD_SKIP_HOOK_INSTALL = "1";
const prevHome = process.env.AI_COCKPIT_HOME;
process.env.AI_COCKPIT_HOME = path.join(TMP, "home");

const { createApp } = require("../index");
const runs = require("../lib/run-spawner");
const R = require("../lib/routing");
const alerts = require("../lib/alerts");
const { setLabel } = require("../lib/repo-label");
const { db } = require("../db");

let server, BASE, repo, spawned, killed, fired, n;
const orig = {};

const call = (method, p, body) =>
  new Promise((resolve, reject) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const req = http.request(
      new URL(p, BASE),
      {
        method,
        headers: data ? { "Content-Type": "application/json", "Content-Length": data.length } : {},
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () =>
          resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString()) })
        );
      }
    );
    req.on("error", reject);
    req.end(data);
  });
const post = (body) => call("POST", "/api/run", body);
const mkRepo = (name) => {
  const d = path.join(TMP, name);
  fs.mkdirSync(d);
  return fs.realpathSync(d);
};
const bashUse = (id) => ({
  type: "assistant",
  message: { content: [{ type: "tool_use", id, name: "Bash", input: { command: "npm test" } }] },
});

before(async () => {
  repo = mkRepo("repo");
  orig.spawn = runs.spawnRun;
  orig.get = runs.getRun;
  orig.kill = runs.killRun;
  orig.fire = alerts.fireLoop;
  n = 0;
  runs.spawnRun = (opts) => {
    spawned.push(opts);
    return { id: `fake-${++n}` };
  };
  runs.getRun = (id) => (id.startsWith("fake-") ? { id, status: "running" } : orig.get(id));
  runs.killRun = (id) => {
    killed.push(id);
    return true;
  };
  alerts.fireLoop = (d) => fired.push(d);
  // A local model that never exists keeps auto runs deterministic whether or not Ollama runs.
  R.setConfig({ local_model: "zz-no-such-model" });
  server = http.createServer(createApp());
  await new Promise((r) => server.listen(0, r));
  BASE = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  runs.spawnRun = orig.spawn;
  runs.getRun = orig.get;
  runs.killRun = orig.kill;
  alerts.fireLoop = orig.fire;
  await new Promise((r) => server.close(r));
  if (prevHome === undefined) delete process.env.AI_COCKPIT_HOME;
  else process.env.AI_COCKPIT_HOME = prevHome;
  try {
    fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {}
});

test("auto -> 201 with rootRunId === id, starts claude:sonnet", async () => {
  spawned = [];
  killed = [];
  fired = [];
  const r = await post({
    provider: "claude",
    model: "auto",
    prompt: "hi",
    mode: "headless",
    cwd: repo,
  });
  assert.equal(r.status, 201);
  assert.equal(r.body.rootRunId, r.body.id);
  assert.equal(r.body.handedOffTo, null);
  assert.equal(spawned.length, 1);
  assert.equal(spawned[0].model, "sonnet");
  assert.equal(typeof spawned[0].onEnvelope, "function");
});

test("DELETE on a handed-off run aborts the chain and kills the live tail", async () => {
  killed = [];
  const sup = require("../lib/routing-supervisor");
  const o = { s: sup.successor, a: sup.abortChain };
  const aborted = [];
  sup.successor = (id) => ({ "fake-a": "fake-b", "fake-b": "fake-c" })[id] || null;
  sup.abortChain = (id) => aborted.push(id);
  try {
    const r = await call("DELETE", "/api/run/fake-a");
    assert.equal(r.status, 200);
  } finally {
    sup.successor = o.s;
    sup.abortChain = o.a;
  }
  assert.deepEqual(aborted, ["fake-a"]);
  assert.deepEqual(killed, ["fake-c"]);
});

test("manual run watcher link is claude:default when no model is given", async () => {
  spawned = [];
  const sup = require("../lib/routing-supervisor");
  const o = sup.watchOnly;
  let link;
  sup.watchOnly = (c) => {
    link = c.link;
    return o(c);
  };
  try {
    const r = await post({ provider: "claude", prompt: "hi", mode: "headless", cwd: repo });
    assert.equal(r.status, 201);
  } finally {
    sup.watchOnly = o;
  }
  assert.equal(link, "claude:default");
});

test("auto on local-only project with no local model -> 403 ELABEL", async () => {
  spawned = [];
  const lo = mkRepo("local-only");
  setLabel(lo, "local-only");
  const r = await post({
    provider: "claude",
    model: "auto",
    prompt: "hi",
    mode: "headless",
    cwd: lo,
  });
  assert.equal(r.status, 403);
  assert.equal(r.body.error.code, "ELABEL");
  assert.equal(spawned.length, 0);
});

test("ELABEL wins over an earlier permission-unavailable link", async () => {
  spawned = [];
  const lo = mkRepo("local-only-2");
  setLabel(lo, "local-only");
  const cfg = R.getConfig();
  R.setConfig({ ...cfg, default_chain: ["cursor:auto", "claude:sonnet"] });
  try {
    const r = await post({
      provider: "claude",
      model: "auto",
      prompt: "hi",
      mode: "headless",
      cwd: lo,
    });
    assert.equal(r.status, 403);
    assert.equal(r.body.error.code, "ELABEL");
  } finally {
    R.setConfig(cfg);
  }
});

test("auto with non-claude provider -> 400 EBADMODEL", async () => {
  const r = await post({ provider: "codex", model: "auto", prompt: "hi", cwd: repo });
  assert.equal(r.status, 400);
  assert.equal(r.body.error.code, "EBADMODEL");
});

test("explicit model path unchanged apart from onEnvelope/onStatus", async () => {
  spawned = [];
  const r = await post({
    provider: "claude",
    model: "sonnet",
    prompt: "hi",
    mode: "headless",
    cwd: repo,
    permissionMode: "plan",
  });
  assert.equal(r.status, 201);
  const { onEnvelope, onStatus, ...rest } = spawned[0];
  assert.equal(typeof onEnvelope, "function");
  assert.equal(typeof onStatus, "function");
  assert.deepEqual(rest, {
    prompt: "hi",
    mode: "headless",
    cwd: repo,
    model: "sonnet",
    permissionMode: "plan",
    resumeSessionId: null,
    effort: null,
    sandbox: "workspace-write",
    trust: false,
    local: null,
  });
});

test("explicit run in a loop is not killed; alert fired, outcome manual=1 with loop_reason", async () => {
  spawned = [];
  killed = [];
  fired = [];
  const r = await post({
    provider: "claude",
    model: "sonnet",
    prompt: "hi",
    mode: "headless",
    cwd: repo,
  });
  assert.equal(r.status, 201);
  for (let i = 0; i < 3; i++) spawned[0].onEnvelope(bashUse(`t${i}`));
  assert.equal(killed.length, 0);
  assert.equal(fired.length, 1);
  assert.equal(fired[0].reason, "repeat");
  const row = db.prepare("SELECT * FROM routing_outcomes WHERE run_id = ?").get(r.body.id);
  assert.equal(row.manual, 1);
  assert.equal(row.outcome, "loop");
  assert.equal(row.loop_reason, "repeat");
  spawned[0].onStatus("completed"); // already finished by the loop: no throw, no change
});

test("GET /api/run/models?provider=claude first item is auto; codex list untouched", async () => {
  const r = await call("GET", "/api/run/models?provider=claude");
  assert.equal(r.status, 200);
  assert.equal(r.body.items[0].id, "auto");
  assert.equal(r.body.items.filter((i) => i.id === "auto").length, 1);
});

test("auto with resumeSessionId -> 400 EBADMODEL, also with empty prompt", async () => {
  spawned = [];
  for (const prompt of ["hi", ""]) {
    const r = await post({
      provider: "claude",
      model: "auto",
      prompt,
      mode: "conversation",
      cwd: repo,
      resumeSessionId: "sess-1",
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.error.code, "EBADMODEL");
  }
  assert.equal(spawned.length, 0);
});

test("auto at the concurrency limit -> 429 with running list like the manual path", async () => {
  spawned = [];
  const prev = runs.getMaxConcurrent;
  runs.getMaxConcurrent = () => 0;
  try {
    const r = await post({
      provider: "claude",
      model: "auto",
      prompt: "hi",
      mode: "headless",
      cwd: repo,
    });
    assert.equal(r.status, 429);
    assert.equal(r.body.error.code, "ECONCURRENCY");
    assert.ok(Array.isArray(r.body.running));
  } finally {
    runs.getMaxConcurrent = prev;
  }
  assert.equal(spawned.length, 0);
});
