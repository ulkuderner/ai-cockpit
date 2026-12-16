/**
 * @file Tests for the loop detector (repeat / error / idle) and the Claude stream-json envelope adapter.
 * @author Caglar Ulkuderner
 */

const test = require("node:test");
const assert = require("node:assert");
const {
  createDetector,
  toolEventsFromClaudeEnvelope,
  inputKey,
  DEFAULT_THRESHOLDS,
} = require("../lib/loop-detector");

const call = (tool, input) => ({ tool, inputKey: inputKey(input) });

test("defaults match the spec", () => {
  assert.deepEqual(DEFAULT_THRESHOLDS, {
    repeat_window: 10,
    repeat_count: 3,
    error_repeat: 3,
    idle_minutes: 15,
    idle_tokens: 200000,
  });
});

test("repeat: same tool+input 3 times in last 10 fires", () => {
  const d = createDetector();
  const ev = call("Bash", { command: "npm test" });
  assert.equal(d.push(ev), null);
  d.push({ tool: "Read", inputKey: "x" });
  assert.equal(d.push(ev), null);
  const r = d.push(ev);
  assert.equal(r.reason, "repeat");
  assert.ok(r.detail.startsWith("Bash ") && r.detail.length <= 200);
});

test("repeat: occurrences outside the 10-call window do not count", () => {
  const d = createDetector();
  const ev = call("Bash", { command: "x" });
  d.push(ev);
  d.push(ev);
  for (let i = 0; i < 9; i++) assert.equal(d.push({ tool: "Read", inputKey: "k" + i }), null);
  assert.equal(d.push(ev), null);
});

test("repeat: a successful file change resets the window", () => {
  const d = createDetector();
  const ev = call("Bash", { command: "npm test" });
  d.push(ev);
  d.push(ev);
  d.push({ fileChanged: true });
  assert.equal(d.push(ev), null);
  assert.equal(d.push(ev), null);
});

test("error: same error 3 times in a row fires; a different error resets", () => {
  const d = createDetector();
  assert.equal(d.push({ error: "boom" }), null);
  assert.equal(d.push({ error: "boom" }), null);
  assert.equal(d.push({ error: "other" }), null);
  assert.equal(d.push({ error: "boom" }), null);
  assert.equal(d.push({ error: "boom" }), null);
  const r = d.push({ error: "boom" });
  assert.equal(r.reason, "error");
  assert.equal(r.detail, "boom");
});

test("idle: 200000 tokens within 15 min without file change fires; fileChanged resets", () => {
  let t = 0;
  const d = createDetector(undefined, { now: () => t });
  assert.equal(d.push({ tokens: 100000 }), null);
  t = 60000;
  d.push({ fileChanged: true });
  assert.equal(d.push({ tokens: 150000 }), null);
  t = 120000;
  assert.equal(d.push({ tokens: 50000 }).reason, "idle");
});

test("idle: tokens older than idle_minutes are dropped", () => {
  let t = 0;
  const d = createDetector(undefined, { now: () => t });
  d.push({ tokens: 150000 });
  t = 16 * 60000;
  assert.equal(d.push({ tokens: 150000 }), null);
});

test("idle is off when readOnly", () => {
  const d = createDetector(undefined, { readOnly: true, now: () => 0 });
  assert.equal(d.push({ tokens: 500000 }), null);
});

test("inputKey is stable under key order", () => {
  assert.equal(inputKey({ a: 1, b: { c: 1, d: 2 } }), inputKey({ b: { d: 2, c: 1 }, a: 1 }));
  assert.notEqual(inputKey({ a: 1 }), inputKey({ a: 2 }));
});

test("toolEventsFromClaudeEnvelope: tool_use, tool_result error, result usage", () => {
  const use = {
    type: "assistant",
    message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }] },
  };
  assert.deepEqual(toolEventsFromClaudeEnvelope(use), [
    { tool: "Bash", inputKey: inputKey({ command: "ls" }), inputPreview: '{"command":"ls"}' },
  ]);
  const err = {
    type: "user",
    message: {
      content: [{ type: "tool_result", tool_use_id: "t1", is_error: true, content: "bad" }],
    },
  };
  assert.deepEqual(toolEventsFromClaudeEnvelope(err), [{ error: "bad" }]);
  const res = { type: "result", usage: { input_tokens: 10, output_tokens: 5 } };
  assert.deepEqual(toolEventsFromClaudeEnvelope(res), []);
  const withUsage = {
    type: "assistant",
    message: { content: [], usage: { input_tokens: 10, output_tokens: 5 } },
  };
  assert.deepEqual(toolEventsFromClaudeEnvelope(withUsage), [
    { tokens: 15, inputTokens: 10, outputTokens: 5 },
  ]);
});

test("tokens are counted once per message.id across split assistant envelopes", () => {
  const st = {};
  const part = (id) => ({
    type: "assistant",
    message: { id, content: [], usage: { input_tokens: 10, output_tokens: 5 } },
  });
  assert.equal(toolEventsFromClaudeEnvelope(part("m1"), st).length, 1);
  assert.deepEqual(toolEventsFromClaudeEnvelope(part("m1"), st), []);
  assert.equal(toolEventsFromClaudeEnvelope(part("m2"), st).length, 1);
});

test("is_error tool_result with empty content yields 'tool error'", () => {
  const env = (content) => ({
    type: "user",
    message: { content: [{ type: "tool_result", tool_use_id: "x", is_error: true, content }] },
  });
  assert.deepEqual(toolEventsFromClaudeEnvelope(env("")), [{ error: "tool error" }]);
  assert.deepEqual(toolEventsFromClaudeEnvelope(env(undefined)), [{ error: "tool error" }]);
});

test("toolEventsFromClaudeEnvelope never throws on malformed input", () => {
  for (const e of [
    null,
    undefined,
    {},
    { type: "assistant", message: { content: "x" } },
    { type: "weird" },
  ])
    assert.deepEqual(toolEventsFromClaudeEnvelope(e), []);
});

test("fileChanged: successful Edit/Write/MultiEdit/NotebookEdit tool_result", () => {
  const st = {};
  const run = (e) => toolEventsFromClaudeEnvelope(e, st);
  for (const name of ["Edit", "Write", "MultiEdit", "NotebookEdit"]) {
    const id = "id-" + name;
    run({
      type: "assistant",
      message: { content: [{ type: "tool_use", id, name, input: { f: 1 } }] },
    });
    const out = run({
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] },
    });
    assert.deepEqual(out, [{ fileChanged: true }]);
  }
  run({
    type: "assistant",
    message: { content: [{ type: "tool_use", id: "r1", name: "Read", input: {} }] },
  });
  assert.deepEqual(
    run({
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: "r1", content: "ok" }] },
    }),
    []
  );
});

test("repeat detail is the readable input preview", () => {
  const d = createDetector();
  const ev = { tool: "Bash", inputKey: "k", inputPreview: '{"command":"npm test"}' };
  d.push(ev);
  d.push(ev);
  assert.equal(d.push(ev).detail, 'Bash {"command":"npm test"}');
});

test("separate states do not share tool_use ids", () => {
  const a = {};
  const b = {};
  toolEventsFromClaudeEnvelope(
    {
      type: "assistant",
      message: { content: [{ type: "tool_use", id: "z", name: "Edit", input: {} }] },
    },
    a
  );
  const res = {
    type: "user",
    message: { content: [{ type: "tool_result", tool_use_id: "z", content: "ok" }] },
  };
  assert.deepEqual(toolEventsFromClaudeEnvelope(res, b), []);
  assert.deepEqual(toolEventsFromClaudeEnvelope(res, a), [{ fileChanged: true }]);
});
