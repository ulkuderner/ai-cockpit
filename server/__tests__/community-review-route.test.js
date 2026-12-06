/**
 * @file Tests for the task review HTTP routes: body validation, the label-gated 409, the GET shape and the reviewModel config field.
 * @author Caglar Ulkuderner
 */

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const express = require("express");
const c = require("../lib/community");
const router = require("../routes/community");

// Git runs only through the module's runner (see no-mutating-git-in-tests.test.js).
const git = (cwd, args) => c._git(cwd, args);
let root;
let repo;
let server;
let prevHome;
let prevUserHome;

before(async () => {
  prevHome = process.env.AI_COCKPIT_HOME;
  prevUserHome = process.env.HOME;
  root = fs.mkdtempSync(path.join(os.tmpdir(), "community-review-route-"));
  process.env.AI_COCKPIT_HOME = path.join(root, "home");
  process.env.HOME = path.join(root, "userhome"); // no real models.json label either
  repo = path.join(root, "repo");
  fs.mkdirSync(repo);
  await git(repo, ["init", "-q", "-b", "main"]);
  fs.writeFileSync(path.join(repo, "plan.md"), "# Plan\n\n### Task 1: İlk\nGövde 1\n");
  c.writeConfig({ provider: "local", localPath: repo, planFile: "plan.md" });
  server = express().use(express.json()).use(router).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
});

after(() => {
  server.close();
  if (prevHome === undefined) delete process.env.AI_COCKPIT_HOME;
  else process.env.AI_COCKPIT_HOME = prevHome;
  process.env.HOME = prevUserHome;
  fs.rmSync(root, { recursive: true, force: true });
});

const call = (method, url, body) =>
  new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: server.address().port,
        path: url,
        method,
        headers: { "Content-Type": "application/json" },
      },
      (res) => {
        let text = "";
        res.on("data", (d) => (text += d));
        res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(text || "null") }));
      }
    );
    req.on("error", reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });

test("review routes: 400 on bad body, 409 from a cloud reviewer on a local-only repo", async () => {
  assert.equal((await call("POST", "/tasks/1/review", { reviewer: "gemini" })).status, 400);
  assert.equal((await call("POST", "/tasks/1/review/decision", { decision: "belki" })).status, 400);
  assert.equal((await call("POST", "/tasks/1/review/post", { ref: "" })).status, 400);
  assert.equal((await call("POST", "/tasks/1/review/post", {})).status, 400);
  assert.equal((await call("POST", "/tasks/x/review", {})).status, 400);
  assert.equal((await call("POST", "/tasks/1/review", { reviewer: "claude" })).status, 409); // no label: local-only
});

test("GET review returns record null with the label, and 404 for a missing preview", async () => {
  const res = await call("GET", "/tasks/1/review");
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { record: null, label: "local-only", explicit: false });
  assert.equal((await call("GET", "/tasks/1/review/comment")).status, 404);
  assert.equal(
    (await call("POST", "/tasks/1/review/decision", { decision: "approve" })).status,
    404
  );
});

test("PUT /config keeps reviewModel and never stores a data label", async () => {
  const body = { provider: "local", localPath: repo, planFile: "plan.md" };
  const ok = await call("PUT", "/config", {
    ...body,
    reviewModel: "qwen3.6:8b",
    dataLabel: "cloud-ok",
  });
  assert.equal(ok.status, 200);
  const cfg = (await call("GET", "/config")).body;
  assert.equal(cfg.reviewModel, "qwen3.6:8b");
  assert.equal("dataLabel" in cfg, false);
  assert.equal(
    (await call("PUT", "/config", { ...body, reviewModel: "glm-5.3:cloud" })).status,
    400
  );
});
