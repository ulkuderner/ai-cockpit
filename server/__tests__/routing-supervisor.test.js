/**
 * @file Tests for the routing chain supervisor: automatic handoff on loop, outcome rows, stop rules and the Codex/Cursor envelope adapters.
 * @author Caglar Ulkuderner
 */

const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "routing-sup-"));
const prev = {
  home: process.env.AI_COCKPIT_HOME,
  db: process.env.DASHBOARD_DB_PATH,
  skip: process.env.DASHBOARD_SKIP_HOOK_INSTALL,
};
process.env.AI_COCKPIT_HOME = path.join(root, "home");
process.env.DASHBOARD_DB_PATH = path.join(root, "t.db");
process.env.DASHBOARD_SKIP_HOOK_INSTALL = "1";

const S = require("../lib/routing-supervisor");
const R = require("../lib/routing");
const { setLabel } = require("../lib/repo-label");
const { db } = require("../db");

const up = async () => ({ running: true, models: [{ name: "qwen3" }] });
const down = async () => ({ running: false, models: [] });
const CHAIN = ["ollama:qwen3", "ollama:qwen3", "claude:sonnet"];
let cwd;

before(() => {
  cwd = fs.realpathSync(fs.mkdtempSync(path.join(root, "demo-repo-")));
});
after(() => {
  for (const [k, v] of [
    ["AI_COCKPIT_HOME", prev.home],
    ["DASHBOARD_DB_PATH", prev.db],
    ["DASHBOARD_SKIP_HOOK_INSTALL", prev.skip],
  ])
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
});
beforeEach(() => {
  db.prepare("DELETE FROM routing_outcomes").run();
  S.__reset();
  R.setConfig({});
});

/** Fake spawner set with a shared call log; killRun fires onStatus("killed") synchronously like the real ones. */
function fakes({ throwOn } = {}) {
  const log = [];
  const runs = [];
  let n = 0;
  const make = (provider) => ({
    spawnRun(args) {
      if (throwOn && throwOn(provider, runs.length)) {
        log.push(`spawn-fail:${provider}`);
        throw Object.assign(new Error("concurrency limit reached"), { code: "ECONCURRENCY" });
      }
      const h = { id: `run-${++n}`, provider, status: "spawning" };
      runs.push({ h, args, provider });
      log.push(`spawn:${provider}`);
      return h;
    },
    killRun(id) {
      log.push(`kill:${id}`);
      const r = runs.find((x) => x.h.id === id);
      if (r && r.h.status !== "killed") {
        r.h.status = "killed";
        r.args.onStatus?.("killed");
      }
      return true;
    },
    liveCount: () =>
      runs.filter((r) => r.provider === provider && r.h.status === "spawning").length,
    getMaxConcurrent: () => 100,
  });
  const spawners = { claude: make("claude"), codex: make("codex"), cursor: make("cursor") };
  const broadcasts = [];
  const alerts = [];
  const stamps = [];
  const deps = {
    spawners,
    discover: up,
    stampRun: (t, id, o) => stamps.push([t, id, o]),
    broadcast: (type, data) => broadcasts.push([type, data]),
    fireLoopAlert: (d) => alerts.push(d),
    gitStatus: async () => " M src/a.js\n?? notes.txt",
    now: () => 1000,
  };
  return { log, runs, deps, broadcasts, alerts, stamps };
}

const rows = () => db.prepare("SELECT * FROM routing_outcomes ORDER BY id").all();
const bashUse = (id) => ({
  type: "assistant",
  message: {
    content: [{ type: "tool_use", id, name: "Bash", input: { command: "npm test" } }],
  },
});
/** Feed the same tool call 3 times: trips the default repeat threshold. */
const loop = (run) => {
  for (let i = 0; i < 3; i++) run.args.onEnvelope(bashUse(`t${i}`));
};
const settle = () => new Promise((r) => setImmediate(r));
const base = (over = {}) => ({
  chain: CHAIN,
  cwd,
  runKind: "headless",
  prompt: "fix the failing test",
  mode: "headless",
  permissionMode: "acceptEdits",
  effort: "high",
  ownerUserId: "u1",
  ...over,
});

test("auto chain: ollama down -> starts claude:sonnet, outcome rows unavailable,unavailable,running", async () => {
  const f = fakes();
  f.deps.discover = down;
  const h = await S.startChain(base(), f.deps);
  assert.equal(f.runs.length, 1);
  assert.equal(f.runs[0].provider, "claude");
  assert.equal(f.runs[0].args.model, "sonnet");
  assert.equal(f.runs[0].args.local, null);
  assert.deepEqual(
    rows().map((r) => r.outcome),
    ["unavailable", "unavailable", "running"]
  );
  assert.ok(rows().every((r) => r.root_run_id === h.id));
  assert.deepEqual(
    rows().map((r) => r.link_index),
    [0, 1, 2]
  );
  assert.equal(S.rootOf(h.id), h.id);
});

test("claude link receives headroomProject", async () => {
  const f = fakes();
  f.deps.discover = down;
  await S.startChain(base({ headroomProject: "proj-x" }), f.deps);
  assert.equal(f.runs[0].args.headroomProject, "proj-x");
});

test("no startable link -> throws first reason; local-only label -> ELABEL 403", async () => {
  const f = fakes();
  f.deps.discover = down;
  await assert.rejects(S.startChain(base({ chain: ["ollama:qwen3"] }), f.deps), /Ollama/);
  setLabel(cwd, "local-only");
  try {
    await assert.rejects(S.startChain(base({ chain: ["claude:sonnet"] }), f.deps), (e) => {
      assert.equal(e.status, 403);
      assert.equal(e.code, "ELABEL");
      return true;
    });
  } finally {
    setLabel(cwd, "cloud-ok");
  }
});

test("loop on link 0 -> handoff recorded before killRun, link 1 spawned with handoff note and pitfalls, run_handoff broadcast", async () => {
  const f = fakes();
  // A past loop in another chain shows up as a pitfall for the ollama link.
  R.recordOutcome({
    root_run_id: "old-root",
    link: "ollama:qwen3",
    project_key: require("../lib/repo-label").repoKey(cwd),
    outcome: "loop",
    loop_detail: "Read same file",
  });
  const h = await S.startChain(base(), f.deps);
  const first = f.runs[0];
  assert.equal(first.args.local.name, "qwen3");
  // The handoff is recorded before killRun runs (the kill callback must not look like a user kill).
  const realKill = f.deps.spawners.claude.killRun;
  let atKill;
  f.deps.spawners.claude.killRun = (id) => {
    atKill = rows().find((x) => x.run_id === id).outcome;
    return realKill(id);
  };
  first.args.onStatus("running");
  loop(first);
  await settle();
  await settle();
  assert.equal(f.runs.length, 2);
  // Kill happens before the successor spawn, and the kill callback did not record "killed".
  assert.deepEqual(f.log, ["spawn:claude", `kill:${h.id}`, "spawn:claude"]);
  const succ = f.runs[1];
  assert.equal(atKill, "loop");
  assert.equal(S.successor(h.id), succ.h.id);
  assert.equal(S.rootOf(succ.h.id), h.id);
  const p = succ.args.prompt;
  assert.match(p, /^Bu projede bilinen tuzaklar/);
  assert.match(p, /"Read same file"/);
  assert.match(p, /fix the failing test/);
  assert.match(p, /"ollama:qwen3"/);
  assert.match(p, /"repeat"/);
  assert.match(p, /M src\/a\.js/);
  assert.match(p, /Önce çalışma ağacını incele, aynı adımı tekrarlama\./);
  const r = rows().filter((x) => x.root_run_id === h.id);
  assert.equal(r[0].outcome, "loop");
  assert.equal(r[0].loop_reason, "repeat");
  assert.match(r[0].loop_detail, /^Bash /);
  assert.equal(r[1].outcome, "running");
  assert.equal(r[1].link_index, 1);
  assert.deepEqual(
    f.broadcasts.find(([t]) => t === "run_handoff"),
    [
      "run_handoff",
      {
        runId: succ.h.id,
        rootRunId: h.id,
        fromRunId: h.id,
        toRunId: succ.h.id,
        link: "ollama:qwen3",
        reason: "repeat",
      },
    ]
  );
});

test("successor inherits permissionMode/effort and owner", async () => {
  const f = fakes();
  const h = await S.startChain(base({ permissionMode: "acceptEdits", effort: "max" }), f.deps);
  loop(f.runs[0]);
  await settle();
  await settle();
  const succ = f.runs[1];
  assert.equal(succ.args.permissionMode, "acceptEdits");
  assert.equal(succ.args.effort, "max");
  assert.equal(succ.args.mode, "headless");
  assert.equal(succ.args.cwd, cwd);
  assert.equal(succ.args.resumeSessionId, undefined);
  assert.deepEqual(f.stamps.at(-1), ["dashboard_runs", succ.h.id, { ownerUserId: "u1", cwd }]);
  assert.ok(f.stamps.some(([, id]) => id === h.id));
});

test("user kill (status killed without loop) -> outcome killed, no successor", async () => {
  const f = fakes();
  const h = await S.startChain(base(), f.deps);
  f.deps.spawners.claude.killRun(h.id);
  await settle();
  assert.equal(f.runs.length, 1);
  assert.equal(S.successor(h.id), null);
  assert.equal(rows().at(-1).outcome, "killed");
});

test("completed -> outcome completed with duration, tokens, tool_calls, file_changed", async () => {
  const f = fakes();
  let t = 1000;
  f.deps.now = () => t;
  await S.startChain(base(), f.deps);
  const run = f.runs[0];
  run.args.onEnvelope({
    type: "assistant",
    message: {
      id: "m1",
      content: [{ type: "tool_use", id: "e1", name: "Edit", input: { file_path: "a.js" } }],
      usage: { input_tokens: 100, output_tokens: 20 },
    },
  });
  run.args.onEnvelope({
    type: "user",
    message: { content: [{ type: "tool_result", tool_use_id: "e1", content: "ok" }] },
  });
  t = 6000;
  run.args.onStatus("completed");
  const r = rows().at(-1);
  assert.equal(r.outcome, "completed");
  assert.equal(r.duration_ms, 5000);
  assert.equal(r.input_tokens, 100);
  assert.equal(r.output_tokens, 20);
  assert.equal(r.tool_calls, 1);
  assert.equal(r.file_changed, 1);
  assert.ok(r.ended_at);
});

test("successor spawn throws ECONCURRENCY -> outcome error, fireLoopAlert called once, no retry", async () => {
  const f = fakes({ throwOn: (_p, count) => count >= 1 });
  const h = await S.startChain(base(), f.deps);
  loop(f.runs[0]);
  await settle();
  await settle();
  assert.equal(f.log.filter((l) => l.startsWith("spawn-fail")).length, 1);
  assert.equal(f.alerts.length, 1);
  assert.equal(S.successor(h.id), null);
  const r = rows().filter((x) => x.root_run_id === h.id);
  assert.deepEqual(
    r.map((x) => x.outcome),
    ["loop", "error"]
  );
  assert.equal(f.broadcasts.filter(([t]) => t === "run_handoff").length, 0);
});

test("mode conversation -> loop kills, alerts, no successor", async () => {
  const f = fakes();
  const h = await S.startChain(base({ runKind: "conversation", mode: "conversation" }), f.deps);
  loop(f.runs[0]);
  await settle();
  await settle();
  assert.equal(f.runs.length, 1);
  assert.deepEqual(f.log, ["spawn:claude", `kill:${h.id}`]);
  assert.equal(f.alerts.length, 1);
  assert.equal(f.alerts[0].reason, "repeat");
  assert.equal(rows().at(-1).outcome, "loop");
});

test("permissionMode plan -> detector readOnly (idle never fires)", async () => {
  const f = fakes();
  await S.startChain(base({ permissionMode: "plan" }), f.deps);
  const run = f.runs[0];
  for (let i = 0; i < 5; i++)
    run.args.onEnvelope({
      type: "assistant",
      message: { id: `m${i}`, content: [], usage: { input_tokens: 100000, output_tokens: 0 } },
    });
  await settle();
  await settle();
  assert.equal(f.runs.length, 1);
  assert.equal(f.alerts.length, 0);
  assert.equal(f.log.filter((l) => l.startsWith("kill")).length, 0);
});

test("run completes during async handoff preparation -> no handoff", async () => {
  const f = fakes();
  let release;
  f.deps.gitStatus = () => new Promise((r) => (release = r));
  const h = await S.startChain(base(), f.deps);
  loop(f.runs[0]);
  await settle();
  f.runs[0].args.onStatus("completed");
  release("");
  await settle();
  await settle();
  assert.equal(f.runs.length, 1);
  assert.equal(f.log.filter((l) => l.startsWith("kill")).length, 0);
  assert.equal(S.successor(h.id), null);
  assert.equal(
    rows()
      .filter((x) => x.root_run_id === h.id)
      .at(-1).outcome,
    "completed"
  );
});

test("successor/rootOf fall back to routing_outcomes when not in memory", async () => {
  const f = fakes();
  const h = await S.startChain(base(), f.deps);
  loop(f.runs[0]);
  await settle();
  await settle();
  const succ = f.runs[1].h.id;
  S.__reset();
  assert.equal(S.successor(h.id), succ);
  assert.equal(S.rootOf(succ), h.id);
  assert.equal(S.rootOf(h.id), h.id);
  assert.equal(S.successor(succ), null);
  assert.equal(S.rootOf("nope"), null);
  assert.equal(S.successor("nope"), null);
});

test("max_handoffs reached or chain exhausted -> stop + alert", async () => {
  R.setConfig({ max_handoffs: 1 });
  const f = fakes();
  const h = await S.startChain(base(), f.deps);
  loop(f.runs[0]);
  await settle();
  await settle();
  assert.equal(f.runs.length, 2);
  loop(f.runs[1]);
  await settle();
  await settle();
  assert.equal(f.runs.length, 2);
  assert.equal(f.alerts.length, 1);
  assert.equal(f.alerts[0].stopped, "max_handoffs");
  assert.ok(f.log.includes(`kill:${f.runs[1].h.id}`));
  assert.equal(
    rows()
      .filter((x) => x.root_run_id === h.id)
      .at(-1).outcome,
    "loop"
  );

  R.setConfig({});
  const g = fakes();
  await S.startChain(base({ chain: ["claude:sonnet"] }), g.deps);
  loop(g.runs[0]);
  await settle();
  await settle();
  assert.equal(g.runs.length, 1);
  assert.equal(g.alerts.length, 1);
  assert.equal(g.alerts[0].stopped, "exhausted");
});

test("malformed envelopes through onEnvelope never throw", async () => {
  const f = fakes();
  await S.startChain(base({ chain: ["codex:gpt-5", "cursor:auto", "claude:sonnet"] }), f.deps);
  const run = f.runs[0];
  assert.equal(run.provider, "codex");
  for (const e of [
    null,
    undefined,
    7,
    "x",
    { type: "assistant", message: { content: "no" } },
    { type: "weird" },
    { type: "codex_event", method: "item/started", params: null },
    { type: "tool_call", subtype: "started", tool_call: null },
  ])
    assert.doesNotThrow(() => run.args.onEnvelope(e));
  assert.doesNotThrow(() => run.args.onStatus(undefined));
});

test("each link gets a fresh detector (counters reset)", async () => {
  const f = fakes();
  const errEnv = {
    type: "user",
    message: { content: [{ type: "tool_result", tool_use_id: "x", is_error: true, content: "E" }] },
  };
  await S.startChain(base(), f.deps);
  // Two errors leave a shared detector one step from firing; a fresh one starts at zero.
  f.runs[0].args.onEnvelope(errEnv);
  f.runs[0].args.onEnvelope(errEnv);
  loop(f.runs[0]);
  await settle();
  await settle();
  const succ = f.runs[1];
  succ.args.onEnvelope(errEnv);
  await settle();
  await settle();
  assert.equal(f.runs.length, 2);
  assert.equal(f.log.filter((l) => l.startsWith("kill")).length, 1);
});

test("codex adapter: command started/failed, file change, token usage", () => {
  const ev = (method, params) => ({ type: "codex_event", method, params });
  const st = {};
  const [a] = S.toolEventsFromCodexEnvelope(
    ev("item/started", { item: { type: "commandExecution", command: "npm test" } }),
    st
  );
  assert.equal(a.tool, "Command");
  assert.ok(a.inputKey);
  assert.deepEqual(
    S.toolEventsFromCodexEnvelope(
      ev("item/completed", {
        item: { type: "commandExecution", exitCode: 1, aggregatedOutput: "boom" },
      })
    ),
    [{ error: "exit 1: boom" }]
  );
  assert.deepEqual(
    S.toolEventsFromCodexEnvelope(
      ev("item/completed", { item: { type: "fileChange", status: "completed" } })
    ),
    [{ fileChanged: true }]
  );
  assert.deepEqual(
    S.toolEventsFromCodexEnvelope(
      ev("thread/tokenUsage/updated", {
        tokenUsage: { last: { totalTokens: 30, inputTokens: 20, outputTokens: 10 } },
      })
    ),
    [{ tokens: 30, inputTokens: 20, outputTokens: 10 }]
  );
  assert.deepEqual(S.toolEventsFromCodexEnvelope(ev("turn/started", {})), []);
});

test("cursor adapter: tool_call started, completed error, edit success", () => {
  const started = {
    type: "tool_call",
    subtype: "started",
    call_id: "c1",
    tool_call: { shellToolCall: { args: { command: "ls" } } },
  };
  const [a] = S.toolEventsFromCursorEnvelope(started);
  assert.equal(a.tool, "shell");
  assert.deepEqual(
    S.toolEventsFromCursorEnvelope({
      type: "tool_call",
      subtype: "completed",
      tool_call: { shellToolCall: { args: {}, result: { error: { message: "nope" } } } },
    }),
    [{ error: "nope" }]
  );
  assert.deepEqual(
    S.toolEventsFromCursorEnvelope({
      type: "tool_call",
      subtype: "completed",
      tool_call: { editToolCall: { args: {}, result: { success: {} } } },
    }),
    [{ fileChanged: true }]
  );
  assert.deepEqual(S.toolEventsFromCursorEnvelope({ type: "assistant" }), []);
});

test("alerts.fireLoop with no loop rule fires nothing and never throws", () => {
  assert.deepEqual(
    require("../lib/alerts").fireLoop({ reason: "repeat", link: "claude:sonnet" }),
    []
  );
  assert.deepEqual(require("../lib/alerts").fireLoop(undefined), []);
});

test("linkPermissions: successor is never less strict than the original run", () => {
  const ro = { permissionMode: "untrusted", sandbox: "read-only" };
  const ww = { permissionMode: "on-request", sandbox: "workspace-write" };
  const no = { unavailable: "cursor bu izin düzeyini koruyamaz" };
  const rows = [
    // [original, provider, expected]
    [{ permissionMode: "plan" }, "claude", { permissionMode: "plan" }],
    [{ permissionMode: "plan" }, "codex", ro],
    [{ permissionMode: "plan", trust: true }, "cursor", no],
    [{ permissionMode: "default" }, "claude", { permissionMode: "default" }],
    [{ permissionMode: "default" }, "codex", ro],
    [{ permissionMode: "default", trust: true }, "cursor", no],
    [{ permissionMode: "acceptEdits" }, "codex", ww],
    [{ permissionMode: "acceptEdits" }, "cursor", no],
    [{ permissionMode: "acceptEdits", trust: true }, "cursor", {}],
    [{ permissionMode: "bypassPermissions" }, "claude", { permissionMode: "bypassPermissions" }],
    [{ permissionMode: "bypassPermissions", sandbox: "danger-full-access" }, "codex", ww],
    [{ permissionMode: "bypassPermissions" }, "cursor", no],
    [{ permissionMode: "bypassPermissions", trust: true }, "cursor", {}],
    [{}, "claude", { permissionMode: "default" }],
    [{ permissionMode: "weird" }, "codex", ro],
    // Codex original: codex keeps sandbox/approval, claude never escalates.
    [
      { permissionMode: "never", sandbox: "danger-full-access" },
      "codex",
      { permissionMode: "never", sandbox: "danger-full-access" },
    ],
    [
      { permissionMode: "untrusted", sandbox: "workspace-write" },
      "claude",
      { permissionMode: "default" },
    ],
    [
      { permissionMode: "on-request", sandbox: "workspace-write" },
      "claude",
      { permissionMode: "default" },
    ],
    [
      { permissionMode: "never", sandbox: "danger-full-access" },
      "claude",
      { permissionMode: "default" },
    ],
    [{ permissionMode: "on-request", sandbox: "read-only" }, "claude", { permissionMode: "plan" }],
    [{ permissionMode: "on-request", sandbox: "read-only", trust: true }, "cursor", no],
    [
      { permissionMode: "on-request" },
      "codex",
      { permissionMode: "on-request", sandbox: "read-only" },
    ],
  ];
  for (const [orig, provider, want] of rows)
    assert.deepEqual(
      S.linkPermissions(orig, provider),
      want,
      `${JSON.stringify(orig)} -> ${provider}`
    );
});

test("handoff to codex passes explicit stricter permissions; untrusted cursor link is unavailable", async () => {
  const f = fakes();
  const h = await S.startChain(
    base({ chain: ["claude:sonnet", "cursor:auto", "codex:gpt-5"], permissionMode: "default" }),
    f.deps
  );
  loop(f.runs[0]);
  await settle();
  await settle();
  const succ = f.runs[1];
  assert.equal(succ.provider, "codex");
  assert.equal(succ.args.permissionMode, "untrusted");
  assert.equal(succ.args.sandbox, "read-only");
  assert.deepEqual(
    rows()
      .filter((x) => x.root_run_id === h.id)
      .map((x) => [x.link, x.outcome]),
    [
      ["claude:sonnet", "loop"],
      ["cursor:auto", "unavailable"],
      ["codex:gpt-5", "running"],
    ]
  );
});

test("abortChain during a pending handoff preparation -> no successor spawned, tail killed", async () => {
  const f = fakes();
  let release;
  f.deps.gitStatus = () => new Promise((r) => (release = r));
  const h = await S.startChain(base(), f.deps);
  const first = f.runs[0];
  first.args.onStatus("running");
  loop(first);
  await settle();
  S.abortChain(h.id);
  release("");
  await settle();
  await settle();
  assert.equal(f.runs.length, 1);
  assert.equal(S.successor(h.id), null);
  assert.ok(f.log.includes(`kill:${h.id}`));
});

test("finished chain is dropped from memory but successor/rootOf still resolve via mem and DB", async () => {
  const f = fakes();
  const h = await S.startChain(base(), f.deps);
  const first = f.runs[0];
  first.args.onStatus("running");
  loop(first);
  await settle();
  const second = f.runs[1];
  assert.equal(S.__chainCount(), 1);
  second.args.onStatus("completed");
  assert.equal(S.__chainCount(), 0);
  assert.equal(S.rootOf(second.h.id), h.id);
  assert.equal(S.successor(h.id), second.h.id);
  S.abortChain(h.id); // no entry: harmless
});

test("abortChain removes the chain entry; a spawn failure ends the chain", async () => {
  const f = fakes();
  const h = await S.startChain(base(), f.deps);
  assert.equal(S.__chainCount(), 1);
  S.abortChain(h.id);
  assert.equal(S.__chainCount(), 0);
  const g = fakes({ throwOn: (_p, n) => n >= 1 });
  await S.startChain(base(), g.deps);
  g.runs[0].args.onStatus("running");
  loop(g.runs[0]);
  await settle();
  assert.equal(S.__chainCount(), 0);
});

test("alerts.fireLoop cooldown is per run: two runs alert, the same run twice alerts once", () => {
  db.prepare("DELETE FROM alert_events").run();
  db.prepare("DELETE FROM alert_rules").run();
  db.prepare(
    "INSERT INTO alert_rules(id,name,rule_type,config,cooldown_seconds) VALUES('lr','l','loop','{}',300)"
  ).run();
  const { fireLoop, invalidateRuleCache } = require("../lib/alerts");
  invalidateRuleCache();
  const d = (rootRunId) => ({ rootRunId, reason: "repeat", link: "claude:sonnet" });
  assert.equal(fireLoop(d("r1")).length, 1);
  assert.equal(fireLoop(d("r2")).length, 1);
  assert.equal(fireLoop(d("r1")).length, 0);
});
