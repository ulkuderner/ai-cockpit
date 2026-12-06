/**
 * @file Tests that POST /api/run refuses cloud agents in a local-only repo and leaves unlabeled repos alone.
 * @author Caglar Ulkuderner
 */

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "run-label-"));
process.env.DASHBOARD_DB_PATH = path.join(TMP, "dashboard.db");
const prevHome = process.env.AI_COCKPIT_HOME;
process.env.AI_COCKPIT_HOME = path.join(TMP, "home");

const { createApp } = require("../index");
const runs = require("../lib/run-spawner");
const { setLabel } = require("../lib/repo-label");

let server, BASE, repo, spawned, origSpawn;

const post = (body) =>
  new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body));
    const req = http.request(
      new URL("/api/run", BASE),
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "Content-Length": data.length },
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

before(async () => {
  repo = path.join(TMP, "repo");
  fs.mkdirSync(repo);
  repo = fs.realpathSync(repo);
  origSpawn = runs.spawnRun;
  runs.spawnRun = (opts) => {
    spawned.push(opts);
    return { id: "fake-run" };
  };
  const origGet = runs.getRun;
  runs.getRun = (id) => (id === "fake-run" ? { id } : origGet(id));
  runs.__origGet = origGet;
  server = http.createServer(createApp());
  await new Promise((r) => server.listen(0, r));
  BASE = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  runs.spawnRun = origSpawn;
  runs.getRun = runs.__origGet;
  delete runs.__origGet;
  await new Promise((r) => server.close(r));
  if (prevHome === undefined) delete process.env.AI_COCKPIT_HOME;
  else process.env.AI_COCKPIT_HOME = prevHome;
  try {
    fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {}
});

test("local-only repo: 403 ELABEL and nothing is spawned", async () => {
  spawned = [];
  setLabel(repo, "local-only");
  const r = await post({ provider: "claude", prompt: "hi", mode: "headless", cwd: repo });
  assert.equal(r.status, 403);
  assert.equal(r.body.error.code, "ELABEL");
  assert.equal(spawned.length, 0);
});

test("unlabeled repo still spawns by default", async () => {
  spawned = [];
  const other = path.join(TMP, "other");
  fs.mkdirSync(other);
  const r = await post({ provider: "claude", prompt: "hi", mode: "headless", cwd: other });
  assert.equal(r.status, 201);
  assert.equal(spawned.length, 1);
});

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

test("repo-label routes validate input and round-trip", async () => {
  assert.equal(
    (await call("PUT", "/api/models/repo-label", { cwd: repo, label: "x" })).status,
    400
  );
  assert.equal(
    (await call("PUT", "/api/models/repo-label", { cwd: "/nope/nope", label: "cloud-ok" })).status,
    400
  );
  assert.equal(
    (await call("PUT", "/api/models/repo-label", { cwd: repo, label: "cloud-ok" })).status,
    200
  );
  const g = await call("GET", `/api/models/repo-label?cwd=${encodeURIComponent(repo)}`);
  assert.deepEqual(g.body, {
    label: "cloud-ok",
    explicit: true,
    hint: null,
    enforceUnlabeled: false,
  });
  assert.equal(
    (await call("PUT", "/api/models/settings", { enforceUnlabeled: "yes" })).status,
    400
  );
});
