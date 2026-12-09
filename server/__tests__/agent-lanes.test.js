/**
 * @file agent-lanes.test.js
 * @description Unit tests for the agent lane builder and the tool latency aggregation.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { classifyEvent, buildLanes, toolLatency } = require("../lib/agent-lanes");

const T = (s) => `2026-12-09T10:00:${String(s).padStart(2, "0")}.000Z`;
const ms = (s) => Date.parse(T(s));

test("classifyEvent marks errors and warnings", () => {
  assert.equal(classifyEvent({ event_type: "APIError" }), "error");
  assert.equal(classifyEvent({ event_type: "PostToolUseFailure" }), "error");
  assert.equal(classifyEvent({ event_type: "gemini_error_message" }), "error");
  assert.equal(classifyEvent({ event_type: "PostToolUse", is_error: 1 }), "error");
  assert.equal(classifyEvent({ event_type: "Interrupted" }), "warn");
  assert.equal(classifyEvent({ event_type: "Compaction" }), "warn");
  assert.equal(classifyEvent({ event_type: "Notification" }), "warn");
  assert.equal(classifyEvent({ event_type: "codex_turn_aborted" }), "warn");
  assert.equal(classifyEvent({ event_type: "PostToolUse" }), null);
  assert.equal(classifyEvent({ event_type: "Stop" }), null);
});

test("buildLanes: one lane per agent, markers, parallelism and idle gaps", () => {
  const agents = [
    { id: "m", name: "Main", type: "main", status: "completed", started_at: T(0), ended_at: T(50) },
    {
      id: "a",
      name: "A",
      type: "subagent",
      subagent_type: "explore",
      parent_agent_id: "m",
      status: "error",
      started_at: T(5),
      ended_at: T(20),
    },
    {
      id: "b",
      name: "B",
      type: "subagent",
      parent_agent_id: "m",
      status: "completed",
      started_at: T(10),
      ended_at: T(15),
    },
  ];
  const events = [
    { id: 1, agent_id: null, event_type: "UserPromptSubmit", created_at: T(0) },
    { id: 2, agent_id: "a", event_type: "PreToolUse", tool_name: "Bash", created_at: T(6) },
    { id: 3, agent_id: "a", event_type: "APIError", summary: "boom", created_at: T(12) },
    { id: 4, agent_id: "b", event_type: "Interrupted", created_at: T(14) },
    { id: 5, agent_id: "m", event_type: "Stop", created_at: T(50) },
  ];
  const r = buildLanes(agents, events, { idleMs: 20000 });

  assert.equal(r.start, ms(0));
  assert.equal(r.end, ms(50));
  assert.deepEqual(
    r.lanes.map((l) => [l.id, l.depth, l.start, l.end, l.events]),
    [
      ["m", 0, ms(0), ms(50), 2],
      ["a", 1, ms(5), ms(20), 2],
      ["b", 1, ms(10), ms(15), 1],
    ]
  );
  const a = r.lanes.find((l) => l.id === "a");
  assert.deepEqual(a.markers, [
    { t: ms(12), kind: "error", type: "APIError", summary: "boom", id: 3 },
  ]);
  assert.equal(r.lanes.find((l) => l.id === "b").markers[0].kind, "warn");

  // Step function of concurrently running agents.
  assert.deepEqual(r.parallelism, [
    { t: ms(0), n: 1 },
    { t: ms(5), n: 2 },
    { t: ms(10), n: 3 },
    { t: ms(15), n: 2 },
    { t: ms(20), n: 1 },
    { t: ms(50), n: 0 },
  ]);
  assert.equal(r.maxParallel, 3);
  // Only the 14s -> 50s silence exceeds 20s.
  assert.deepEqual(r.idleGaps, [{ start: ms(14), end: ms(50), ms: 36000 }]);
});

test("buildLanes: open agent ends at its last event, or now when working", () => {
  const agents = [
    { id: "m", name: "Main", type: "main", status: "working", started_at: T(0), ended_at: null },
    { id: "x", name: "X", type: "subagent", status: "completed", started_at: T(1), ended_at: null },
  ];
  const events = [{ id: 1, agent_id: "x", event_type: "Stop", created_at: T(9) }];
  const r = buildLanes(agents, events, { now: ms(30) });
  assert.equal(r.lanes[0].end, ms(30));
  assert.equal(r.lanes[0].open, true);
  assert.equal(r.lanes[1].end, ms(9));
  assert.equal(r.lanes[1].open, false);
});

test("buildLanes: empty input", () => {
  const r = buildLanes([], []);
  assert.deepEqual(r.lanes, []);
  assert.deepEqual(r.parallelism, []);
  assert.equal(r.maxParallel, 0);
});

test("toolLatency pairs by tool_use_id, falls back to FIFO per agent+tool", () => {
  const events = [
    {
      event_type: "PreToolUse",
      tool_name: "Bash",
      tool_use_id: "u1",
      agent_id: "m",
      created_at: T(0),
    },
    {
      event_type: "PreToolUse",
      tool_name: "Bash",
      tool_use_id: "u2",
      agent_id: "m",
      created_at: T(1),
    },
    {
      event_type: "PostToolUse",
      tool_name: "Bash",
      tool_use_id: "u2",
      agent_id: "m",
      created_at: T(3),
    },
    {
      event_type: "PostToolUse",
      tool_name: "Bash",
      tool_use_id: "u1",
      agent_id: "m",
      created_at: T(10),
    },
    // No ids: FIFO pairing.
    { event_type: "PreToolUse", tool_name: "Read", agent_id: "m", created_at: T(20) },
    { event_type: "PostToolUse", tool_name: "Read", agent_id: "m", created_at: T(21) },
    // Orphan post is ignored.
    { event_type: "PostToolUse", tool_name: "Grep", agent_id: "m", created_at: T(30) },
  ];
  const r = toolLatency(events);
  assert.deepEqual(
    r.map((x) => [x.tool, x.count, x.last, x.min, x.max]),
    [
      ["Bash", 2, 10000, 2000, 10000],
      ["Read", 1, 1000, 1000, 1000],
    ]
  );
  assert.deepEqual(r[0].samples, [2000, 10000]);
  assert.equal(r[0].p95, 10000);
});

test("toolLatency p95 uses nearest rank and keeps the last 40 samples", () => {
  const events = [];
  for (let i = 0; i < 100; i++) {
    const t0 = Date.UTC(2026, 11, 9, 10, 0, 0) + i * 1000000;
    events.push({
      event_type: "PreToolUse",
      tool_name: "T",
      tool_use_id: `u${i}`,
      created_at: new Date(t0).toISOString(),
    });
    events.push({
      event_type: "PostToolUse",
      tool_name: "T",
      tool_use_id: `u${i}`,
      created_at: new Date(t0 + (i + 1) * 10).toISOString(),
    });
  }
  const [x] = toolLatency(events);
  assert.equal(x.count, 100);
  assert.equal(x.p95, 950);
  assert.equal(x.samples.length, 40);
  assert.equal(x.samples[39], 1000);
});

test("toolLatency pairs Pre/Post written in the same millisecond by id order", () => {
  // Rows arrive Post first (unordered query); the id says Pre was written first.
  const events = [
    { id: 2, event_type: "PostToolUse", tool_name: "Bash", agent_id: "m", created_at: T(0) },
    { id: 1, event_type: "PreToolUse", tool_name: "Bash", agent_id: "m", created_at: T(0) },
  ];
  const r = toolLatency(events);
  assert.deepEqual(
    r.map((x) => [x.tool, x.count, x.last]),
    [["Bash", 1, 0]]
  );
});
