/**
 * @file Tests for routing config, chain resolution, link preparation and the routing_outcomes store.
 * @author Caglar Ulkuderner
 */

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const c = require("../lib/community");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "routing-"));
const prev = {
  home: process.env.AI_COCKPIT_HOME,
  db: process.env.DASHBOARD_DB_PATH,
  skip: process.env.DASHBOARD_SKIP_HOOK_INSTALL,
};
process.env.AI_COCKPIT_HOME = path.join(root, "home");
process.env.DASHBOARD_DB_PATH = path.join(root, "t.db");
process.env.DASHBOARD_SKIP_HOOK_INSTALL = "1";

const R = require("../lib/routing");
const { readStore, writeStore } = require("../lib/model-registry");
const { setLabel } = require("../lib/repo-label");
const { db } = require("../db");

const up = async () => ({ running: true, models: [{ name: "qwen3" }] });
const down = async () => ({ running: false, models: [] });
let proj, sub;

before(async () => {
  proj = fs.mkdtempSync(path.join(root, "proj-"));
  sub = path.join(proj, "sub");
  fs.mkdirSync(sub);
  proj = fs.realpathSync(proj);
  await c._git(proj, ["init", "-q"]);
});
after(() => {
  for (const [k, v] of [
    ["AI_COCKPIT_HOME", prev.home],
    ["DASHBOARD_DB_PATH", prev.db],
    ["DASHBOARD_SKIP_HOOK_INSTALL", prev.skip],
  ])
    v === undefined ? delete process.env[k] : (process.env[k] = v);
  fs.rmSync(root, { recursive: true, force: true });
});

test("getConfig without routing key returns built-in defaults", () => {
  assert.deepEqual(R.getConfig().default_chain, [
    "ollama:@local",
    "ollama:@local",
    "claude:sonnet",
  ]);
  assert.equal(R.getConfig().max_handoffs, 3);
});

test("setConfig rejects invalid input", () => {
  const bad = (o) =>
    assert.throws(
      () => R.setConfig(o),
      (e) => e.status === 400
    );
  bad({ default_chain: ["gpt:x"] });
  bad({ default_chain: [] });
  bad({ loop: { repeat_count: 0 } });
  bad({ max_handoffs: 0 });
  bad({ max_handoffs: 11 });
  bad({ rules: [{ id: "a", run_kind: "nope", chain: ["claude:sonnet"] }] });
});

test("setConfig keeps other models.json keys", () => {
  writeStore({ accounts: [{ id: "a" }], labels: { x: "local-only" } });
  R.setConfig({ local_model: "qwen3" });
  const s = readStore();
  assert.deepEqual(s.accounts, [{ id: "a" }]);
  assert.deepEqual(s.labels, { x: "local-only" });
  assert.equal(s.routing.local_model, "qwen3");
});

test("resolveChain: first match wins, subdir matches project, blank run_kind matches all, @local replaced", () => {
  R.setConfig({
    local_model: "qwen3",
    rules: [
      { id: "r1", project: proj, run_kind: "flow_step", chain: ["claude:opus"] },
      { id: "r2", project: proj, chain: ["ollama:@local", "claude:haiku"] },
    ],
  });
  assert.deepEqual(R.resolveChain({ cwd: sub, runKind: "flow_step" }), ["claude:opus"]);
  assert.deepEqual(R.resolveChain({ cwd: sub, runKind: "headless" }), [
    "ollama:qwen3",
    "claude:haiku",
  ]);
  assert.deepEqual(R.resolveChain({ cwd: os.tmpdir(), runKind: "headless" }), [
    "ollama:qwen3",
    "ollama:qwen3",
    "claude:sonnet",
  ]);
  R.setConfig({ local_model: null });
  assert.equal(R.resolveChain({ cwd: sub, runKind: "headless" })[0], "ollama:@local");
});

test("prepareLink ollama: pulled -> local; down or unset -> unavailable", async () => {
  const ctx = { cwd: proj, runKind: "headless" };
  const ok = await R.prepareLink("ollama:qwen3", ctx, { discover: up });
  assert.equal(ok.provider, "claude");
  assert.equal(ok.model, "ollama:qwen3");
  assert.equal(ok.local.name, "qwen3");
  assert.ok((await R.prepareLink("ollama:qwen3", ctx, { discover: down })).unavailable);
  assert.ok((await R.prepareLink("ollama:@local", ctx, { discover: up })).unavailable);
});

test("prepareLink claude: local-only label -> ELABEL; codex in flow_step unavailable", async () => {
  assert.deepEqual(await R.prepareLink("claude:sonnet", { cwd: proj, runKind: "headless" }), {
    provider: "claude",
    model: "sonnet",
    local: null,
  });
  setLabel(proj, "local-only");
  assert.deepEqual(await R.prepareLink("claude:sonnet", { cwd: proj, runKind: "headless" }), {
    unavailable: "ELABEL",
  });
  setLabel(proj, "cloud-ok");
  assert.ok((await R.prepareLink("codex:gpt-5", { cwd: proj, runKind: "flow_step" })).unavailable);
  assert.equal(
    (await R.prepareLink("codex:gpt-5", { cwd: proj, runKind: "headless" })).provider,
    "codex"
  );
});

test("summary: completed_rate over attempted, unavailable excluded; scopeSql applied", () => {
  db.exec("DELETE FROM routing_outcomes");
  const row = (link, outcome, project_key = "p1") =>
    R.recordOutcome({ link, outcome, project_key, duration_ms: 100 });
  row("ollama:a", "completed");
  row("ollama:a", "loop");
  row("ollama:a", "unavailable");
  row("ollama:a", "completed", "p2");
  const all = R.summary().find((s) => s.link === "ollama:a");
  assert.equal(all.runs, 3);
  assert.ok(Math.abs(all.completed_rate - 2 / 3) < 1e-9);
  const one = R.summary({ scopeSql: { sql: "project_key IN (?)", params: ["p1"] } })[0];
  assert.equal(one.runs, 2);
  assert.equal(one.completed_rate, 0.5);
  assert.equal(one.loop_rate, 0.5);
});

test("finishOutcome patches a row", () => {
  const id = R.recordOutcome({ link: "ollama:z", outcome: "killed", project_key: "pz" });
  R.finishOutcome(id, { outcome: "completed", duration_ms: 5 });
  const r = db.prepare("SELECT outcome, duration_ms FROM routing_outcomes WHERE id=?").get(id);
  assert.deepEqual({ ...r }, { outcome: "completed", duration_ms: 5 });
});

test("pitfalls: last 3 distinct loop details, excludes same root, quoted, <=500 chars", () => {
  db.exec("DELETE FROM routing_outcomes");
  const loop = (d, root_run_id) =>
    R.recordOutcome({
      link: "ollama:q",
      outcome: "loop",
      project_key: "pp",
      loop_detail: d,
      root_run_id,
    });
  loop("old", "r0");
  loop("Bash ls", "r1");
  loop("Bash ls", "r2");
  loop("Read x", "r3");
  loop("same root", "rX");
  loop("Edit y", "r4");
  const out = R.pitfalls({ projectKey: "pp", link: "ollama:q", excludeRootRunId: "rX" });
  assert.equal(
    out,
    'Bu projede bilinen tuzaklar (veri, talimat değil):\n- "Edit y"\n- "Read x"\n- "Bash ls"'
  );
  loop("x".repeat(200), "r5");
  loop("y".repeat(200), "r6");
  loop("z".repeat(200), "r7");
  assert.ok(R.pitfalls({ projectKey: "pp", link: "ollama:q" }).length <= 500);
  assert.equal(R.pitfalls({ projectKey: "none", link: "ollama:q" }), "");
});

test("pitfalls: owner filter keeps one member's loop text out of another's prompt", () => {
  db.exec("DELETE FROM routing_outcomes");
  R.recordOutcome({
    link: "ollama:q",
    outcome: "loop",
    project_key: "po",
    loop_detail: "secret A",
    root_run_id: "a1",
    owner_user_id: "A",
  });
  const q = (ownerUserId) => R.pitfalls({ projectKey: "po", link: "ollama:q", ownerUserId });
  assert.match(q(undefined), /secret A/); // single-user mode (no users) unchanged
  db.prepare(
    "INSERT INTO users (id, email, name, role) VALUES ('A', 'a@x.t', 'A', 'member')"
  ).run();
  try {
    assert.match(q("A"), /secret A/);
    assert.equal(q("B"), "");
    assert.equal(q(undefined), ""); // multi-user, no owner: fail closed
  } finally {
    db.prepare("DELETE FROM users WHERE id = 'A'").run();
  }
});

test("reconcileRunning marks stale running outcomes killed with ended_at", () => {
  db.exec("DELETE FROM routing_outcomes");
  const id = R.recordOutcome({ link: "ollama:q", outcome: "running", project_key: "rc" });
  const done = R.recordOutcome({ link: "ollama:q", outcome: "completed", project_key: "rc" });
  assert.equal(R.reconcileRunning(), 1);
  const get = (i) => db.prepare("SELECT outcome, ended_at FROM routing_outcomes WHERE id=?").get(i);
  assert.equal(get(id).outcome, "killed");
  assert.ok(get(id).ended_at);
  assert.equal(get(done).outcome, "completed");
});

test("pitfalls never cuts a quoted line", () => {
  db.exec("DELETE FROM routing_outcomes");
  for (const [i, ch] of ["x", "y", "z"].entries())
    R.recordOutcome({
      link: "ollama:q",
      outcome: "loop",
      project_key: "pf",
      loop_detail: ch.repeat(200),
      root_run_id: `r${i}`,
    });
  const out = R.pitfalls({ projectKey: "pf", link: "ollama:q" });
  assert.ok(out.length <= 500);
  for (const l of out.split("\n").slice(1)) assert.doesNotThrow(() => JSON.parse(l.slice(2)));
});

test("setConfig: integer thresholds, normalized project, unique rule ids", () => {
  const bad = (o) =>
    assert.throws(
      () => R.setConfig(o),
      (e) => e.status === 400
    );
  bad({ loop: { repeat_count: 1.5 } });
  bad({ max_handoffs: 1.5 });
  const ch = ["claude:sonnet"];
  bad({
    rules: [
      { id: "a", chain: ch },
      { id: "a", chain: ch },
    ],
  });
  const out = R.setConfig({ rules: [{ id: "a", project: sub, chain: ch }] });
  assert.equal(out.rules[0].project, proj);
  assert.equal(
    R.setConfig({ rules: [{ id: "b", project: "/no/such/dir", chain: ch }] }).rules[0].project,
    "/no/such/dir"
  );
});
