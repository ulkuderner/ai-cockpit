/**
 * @file Tests for suggestion input collection, evaluation, the /api/suggestions routes and the stale-task sweep.
 * @author Caglar Ulkuderner
 */
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const express = require("express");

const home = fs.mkdtempSync(path.join(os.tmpdir(), "sugg-route-"));
process.env.AI_COCKPIT_HOME = home;
const inputs = require("../lib/suggestions/inputs");
const router = require("../routes/suggestions");
const community = require("../lib/community");

let server;
let base;
before(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api/suggestions", router);
  await new Promise((r) => (server = app.listen(0, "127.0.0.1", r)));
  base = `http://127.0.0.1:${server.address().port}/api/suggestions`;
});
after(() => {
  server.close();
  fs.rmSync(home, { recursive: true, force: true });
});
beforeEach(() => {
  fs.rmSync(path.join(home, "suggestions.json"), { force: true });
  router._setCollect(null);
});

const staleFacts = {
  tasks: [
    {
      id: "7",
      owner: "ben",
      state: "mine",
      estimate_ms: null,
      area: [],
      fixRounds: null,
      model: null,
      stale: true,
      lastActivityAt: "2026-12-06T08:00:00Z",
    },
  ],
  accounts: [],
  localModels: [],
  findings: [],
};
const post = (body) =>
  fetch(`${base}/dismiss`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

test("tasksFromBoard maps branch to plan id and fix rounds", () => {
  const board = {
    tasks: [
      {
        number: 5,
        assignees: ["ben"],
        state: "mine",
        branch: "task/3a-x",
        stale: true,
        last_activity_at: "t",
        area: ["a.js"],
        estimate_ms: 60000,
      },
      { number: 6, assignees: [], state: "open", area: null },
    ],
  };
  const [a, b] = inputs.tasksFromBoard(board, new Map([["3a", 2]]));
  assert.equal(a.id, "3a");
  assert.equal(a.fixRounds, 2);
  assert.equal(a.owner, "ben");
  assert.equal(a.model, null);
  assert.equal(b.id, "6");
  assert.equal(b.fixRounds, null);
  assert.equal(b.owner, null);
  assert.deepEqual(inputs.tasksFromBoard(null, null), []);
  const [c] = inputs.tasksFromBoard(
    {
      tasks: [{ number: 7, branch: "task/4b-y", state: "mine", cost: { model: "claude-opus-4" } }],
    },
    new Map()
  );
  assert.equal(c.model, "claude-opus-4");
});

test("summarize picks the costliest model as the task's model", () => {
  const { summarize } = require("../lib/task-cost");
  const by_model = { "claude-sonnet-4": 0.4, "claude-opus-4": 1.2, local: 0 };
  assert.equal(summarize({ cost_usd: 1.6, by_model }).model, "claude-opus-4");
  assert.equal(summarize({ cost_usd: 0, by_model: { local: 0 } }).model, null);
  assert.equal(summarize(null).model, null);
});

test("accountsFromLimits and accountsFromRegistry", () => {
  const [c] = inputs.accountsFromLimits({
    claude: { five_hour: { used_percent: 85, resets_at: 9e9 }, seven_day: null },
    codex: null,
  });
  assert.equal(c.provider, "claude");
  assert.equal(c.kind, "subscription");
  assert.equal(c.active, true);
  assert.equal(c.ownerIsMe, true);
  const limits = { claude: { five_hour: { used_percent: 90, resets_at: 1 }, seven_day: null } };
  const reg = inputs.accountsFromRegistry(
    [
      { id: "sub:claude", provider: "claude", type: "subscription" },
      { id: "acc:1", provider: "anthropic", type: "api_key" },
      { id: "acc:2", provider: "ollama", type: "local" },
      { id: "acc:3", provider: "x", type: "weird" },
    ],
    limits
  );
  assert.deepEqual(
    reg.map((a) => a.kind),
    ["subscription", "api", "local"]
  );
  assert.equal(reg[0].five_hour.used_percent, 90);
  assert.equal(reg[1].provider, "claude");
  assert.equal(reg[1].active, false);
  assert.equal(reg[1].five_hour, null);
});

test("localModelsFromDiscovery drops cloud models", () => {
  const out = inputs.localModelsFromDiscovery({
    ollama: {
      models: [
        { name: "qwen3:8b", cloud: false },
        { name: "glm:cloud", cloud: true },
      ],
    },
    lmstudio: { models: [{ id: "lm-1" }] },
  });
  assert.deepEqual(out, [{ id: "qwen3:8b" }, { id: "lm-1" }]);
  assert.deepEqual(inputs.localModelsFromDiscovery(null), []);
});

test("findingsFromReviews and listReviews", () => {
  const recs = [
    { number: 5, at: "A", review: { findings: [{ type: "hata" }, { type: "stil" }] } },
    { number: 9 },
  ];
  const out = inputs.findingsFromReviews(recs, [{ number: 5, assignees: ["ben"] }]);
  assert.deepEqual(out, [
    { owner: "ben", taskId: "5", kind: "hata", at: "A" },
    { owner: "ben", taskId: "5", kind: "stil", at: "A" },
  ]);
  // Someone else's findings never reach my cockpit.
  const mixed = [
    { number: 5, review: { findings: [{ type: "hata" }] } },
    { number: 6, review: { findings: [{ type: "hata" }] } },
  ];
  const board = [
    { number: 5, assignees: ["ben"] },
    { number: 6, assignees: ["baskasi"] },
  ];
  assert.deepEqual(
    inputs.findingsFromReviews(mixed, board, "ben").map((f) => f.taskId),
    ["5"]
  );
  const cfg = { provider: "local", localPath: path.join(home, "repo") };
  const slug = path.basename(community.worktreeBase(cfg));
  fs.mkdirSync(path.join(home, "reviews"), { recursive: true });
  fs.writeFileSync(path.join(home, "reviews", `${slug}-4.json`), JSON.stringify({ number: 4 }));
  fs.writeFileSync(path.join(home, "reviews", `${slug}-x.json`), "{}");
  fs.writeFileSync(path.join(home, "reviews", "other-4.json"), JSON.stringify({ number: 99 }));
  assert.deepEqual(community.listReviews(cfg), [{ number: 4 }]);
});

test("evaluate: hot 5h window with no other account gives no card; stale task gives one", () => {
  const hot = {
    id: "sub:claude",
    provider: "claude",
    kind: "subscription",
    ownerIsMe: true,
    active: true,
    five_hour: { used_percent: 85, resets_at: 1 },
    seven_day: null,
  };
  assert.deepEqual(inputs.evaluate({ accounts: [hot] }), []);
  assert.equal(inputs.evaluate(staleFacts).length, 1);
  assert.deepEqual(inputs.evaluate(null), []);
});

test("GET lists, dismiss hides and records history", async () => {
  router._setCollect(async () => staleFacts);
  let j = await (await fetch(base)).json();
  assert.equal(j.items.length, 1);
  assert.deepEqual(j.history, []);
  const { id, signature } = j.items[0];
  assert.equal((await post({ id, signature })).status, 200);
  j = await (await fetch(base)).json();
  assert.equal(j.items.length, 0);
  assert.equal(j.history[0].id, id);
});

test("dismiss validates input and only accepts produced pairs", async () => {
  router._setCollect(async () => staleFacts);
  assert.equal((await post({})).status, 400);
  assert.equal((await post({ id: "stale-task:7" })).status, 400);
  assert.equal((await post({ id: "nope:1", signature: "x" })).status, 404);
  assert.equal((await post({ id: "stale-task:7", signature: "other" })).status, 404);
  const res = await fetch(`${base}/dismiss`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://evil.example" },
    body: JSON.stringify({ id: "stale-task:7", signature: "2026-12-06T08:00:00Z" }),
  });
  assert.equal(res.status, 403);
});

test("GET answers 200 with empty items when collection throws", async () => {
  router._setCollect(async () => {
    throw new Error("boom");
  });
  const res = await fetch(base);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { items: [], history: [] });
});

test("sweep pushes a stale task once, without task text", async () => {
  const sent = [];
  const push = async (title, body) => sent.push([title, body]);
  const collectImpl = async () => staleFacts;
  assert.equal(await inputs.sweep({ collectImpl, push }), 1);
  assert.equal(await inputs.sweep({ collectImpl, push }), 0);
  assert.equal(sent.length, 1);
  assert.match(sent[0][1], /7/);
});
