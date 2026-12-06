/**
 * @file Tests for the pure suggestion rules, including threshold edges.
 * @author Caglar Ulkuderner
 */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const r = require("../lib/suggestions/rules");

const task = (o) => ({
  id: "3a",
  owner: "ben",
  state: "mine",
  estimate_ms: null,
  area: [],
  fixRounds: null,
  model: "sonnet",
  stale: false,
  lastActivityAt: null,
  ...o,
});

test("1 fix round: no card, 2: card with next model", () => {
  assert.deepEqual(r.ruleFixRounds([task({ fixRounds: 1 })]), []);
  const [s] = r.ruleFixRounds([task({ fixRounds: 2 })]);
  assert.equal(s.rule, "fix-rounds");
  assert.equal(s.id, "fix-rounds:3a");
  assert.equal(s.params.to, "opus");
  assert.equal(s.signature, "2");
  assert.deepEqual(s.audience, ["owner"]);
  assert.equal(s.titleKey, "suggestions.fixRounds");
});

test("fix rounds: unknown model still suggests; top model and missing data do not", () => {
  assert.equal(r.ruleFixRounds([task({ fixRounds: 3, model: null })])[0].params.to, null);
  assert.deepEqual(r.ruleFixRounds([task({ fixRounds: 3, model: "opus" })]), []);
  assert.deepEqual(r.ruleFixRounds([task({ fixRounds: null })]), []);
  assert.deepEqual(r.ruleFixRounds([task({ fixRounds: 5, state: "open" })]), []);
  assert.deepEqual(r.ruleFixRounds(null), []);
  assert.deepEqual(r.ruleFixRounds([null, 5, "x"]), []);
});

test("stale task: owner and leader", () => {
  assert.deepEqual(r.ruleStaleTask([task({ stale: false })]), []);
  const [s] = r.ruleStaleTask([task({ stale: true, lastActivityAt: "2026-12-06T08:00:00Z" })]);
  assert.deepEqual(s.audience, ["owner", "leader"]);
  assert.equal(s.titleKey, "suggestions.staleTask");
  assert.equal(s.signature, "2026-12-06T08:00:00Z");
  assert.deepEqual(r.ruleStaleTask(undefined), []);
});

test("rules do not mutate their input", () => {
  const input = [task({ fixRounds: 3, stale: true })];
  const copy = JSON.stringify(input);
  r.ruleFixRounds(input);
  r.ruleStaleTask(input);
  assert.equal(JSON.stringify(input), copy);
});
