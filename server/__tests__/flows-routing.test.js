/**
 * @file Tests for flow steps with model "auto": chain start, successor following, chain-wide timeout, explicit model unchanged, parse rule.
 * @author Caglar Ulkuderner
 */
const { test, mock, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const { runClaude } = require("../lib/flows/agents");
const { parseFlow } = require("../lib/flows/parse");

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

function fakes({ runs = {}, succ = {} } = {}) {
  const killed = [];
  const calls = { start: [], spawn: [] };
  const spawner = {
    getRun: (id) => runs[id],
    killRun: (id) => killed.push(id),
    spawnRun: (o) => {
      calls.spawn.push(o);
      return { id: "x" };
    },
  };
  const supervisor = {
    startChain: async (o) => {
      calls.start.push(o);
      return { id: "r0" };
    },
    successor: (id) => succ[id] || null,
  };
  return { spawner, supervisor, resolveChain: () => ["claude:sonnet"], killed, calls, runs, succ };
}
const opts = { prompt: "p", cwd: "/w", model: "auto", timeoutMs: 100000 };

afterEach(() => mock.timers.reset());

test("auto: link0 killed with successor, link1 completes -> exit 0", async () => {
  mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const f = fakes({
    runs: {
      r0: { status: "killed", exitCode: 143 },
      r1: { status: "completed", exitCode: 0, sessionId: "s1" },
    },
    succ: { r0: "r1" },
  });
  const r = runClaude(opts, f);
  await flush();
  assert.equal(f.calls.start[0].runKind, "flow_step");
  assert.equal(f.calls.start[0].mode, "headless");
  mock.timers.tick(2000);
  mock.timers.tick(2000);
  assert.deepEqual(await r.promise, { exitCode: 0, sessionId: "s1" });
});

test("auto: killed without successor (spawn failed) fails the step", async () => {
  mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const f = fakes({ runs: { r0: { status: "killed", exitCode: 143 } } });
  const r = runClaude(opts, f);
  await flush();
  mock.timers.tick(2000);
  assert.equal((await r.promise).exitCode, 143);
});

test("auto: one timeout spans the chain and kills the current link", async () => {
  mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const f = fakes({
    runs: { r0: { status: "killed" }, r1: { status: "running" } },
    succ: { r0: "r1" },
  });
  const r = runClaude({ ...opts, timeoutMs: 5000 }, f);
  await flush();
  mock.timers.tick(2000);
  mock.timers.tick(3000);
  assert.equal((await r.promise).exitCode, 124);
  assert.deepEqual(f.killed, ["r1"]);
});

test("explicit model step unchanged: spawnRun, no supervisor", async () => {
  mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const f = fakes({ runs: { x: { status: "completed", exitCode: 0 } } });
  f.supervisor.startChain = async () => assert.fail("no chain");
  const r = runClaude({ ...opts, model: "sonnet" }, f);
  mock.timers.tick(2000);
  assert.equal((await r.promise).exitCode, 0);
  assert.equal(f.calls.spawn[0].model, "sonnet");
});

test("parse: model auto only on claude steps", () => {
  const y = (ajan) =>
    `ad: t\nadimlar:\n  - id: a\n    tur: agent\n    rol: r\n    ajan: ${ajan}\n    model: auto\n    girdi: []\n`;
  assert.throws(() => parseFlow(y("codex")), /auto/);
  assert.doesNotThrow(() => parseFlow(y("claude")));
});

test("auto: kill() right after a handoff kills the live successor", async () => {
  mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const f = fakes({
    runs: { r0: { status: "killed" }, r1: { status: "running" } },
    succ: { r0: "r1" },
  });
  const r = runClaude(opts, f);
  await flush();
  r.kill();
  await r.promise;
  assert.deepEqual(f.killed, ["r1"]);
});

test("auto: timeout before the first poll kills the live successor", async () => {
  mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const f = fakes({
    runs: { r0: { status: "killed" }, r1: { status: "running" } },
    succ: { r0: "r1" },
  });
  const r = runClaude({ ...opts, timeoutMs: 1000 }, f);
  await flush();
  mock.timers.tick(1000);
  assert.equal((await r.promise).exitCode, 124);
  assert.deepEqual(f.killed, ["r1"]);
});

// Real behavior: the supervisor sets the successor in the same synchronous step as the kill, so
// a poller never sees "killed" with the successor still pending; null-then-set is not modelled.
test("auto: killed with successor already set on the same tick switches, does not fail", async () => {
  mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const f = fakes({
    runs: { r0: { status: "killed", exitCode: 143 }, r1: { status: "running" } },
    succ: { r0: "r1" },
  });
  const r = runClaude(opts, f);
  let settled = false;
  r.promise.then(() => (settled = true));
  await flush();
  mock.timers.tick(2000);
  await flush();
  assert.equal(settled, false);
  f.runs.r1 = { status: "completed", exitCode: 0 };
  mock.timers.tick(2000);
  assert.equal((await r.promise).exitCode, 0);
});
