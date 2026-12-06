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

const acct = (o) => ({
  id: "claude-1",
  provider: "claude",
  kind: "subscription",
  ownerIsMe: true,
  active: true,
  five_hour: null,
  seven_day: null,
  ...o,
});
const win = (p) => ({ used_percent: p, resets_at: 1000 });
const local = [{ id: "qwen3.6:latest" }];
const small = (o) => task({ estimate_ms: 30 * 60_000, area: ["a.js"], ...o });

test("weekly local: 69 no, 70 yes", () => {
  assert.deepEqual(r.ruleWeeklyLocal([small()], [acct({ seven_day: win(69) })], local), []);
  const [s] = r.ruleWeeklyLocal([small()], [acct({ seven_day: win(70) })], local);
  assert.equal(s.params.model, "qwen3.6:latest");
  assert.equal(s.signature, "1000");
  assert.equal(s.titleKey, "suggestions.weeklyLocal");
});

test("weekly local: small-task edges and missing data", () => {
  const a = [acct({ seven_day: win(80) })];
  const run = (o) => r.ruleWeeklyLocal([small(o)], a, local);
  assert.equal(run({ estimate_ms: 31 * 60_000 }).length, 0);
  assert.equal(run({ estimate_ms: 30 * 60_000 }).length, 1);
  assert.equal(run({ estimate_ms: null }).length, 0);
  assert.equal(run({ area: ["a.js", "b.js"] }).length, 0);
  assert.equal(run({ area: ["src/**"] }).length, 0);
  assert.equal(run({ area: [] }).length, 0);
  assert.equal(run({ state: "open" }).length, 0);
  assert.deepEqual(r.ruleWeeklyLocal([small()], a, []), []);
  assert.deepEqual(r.ruleWeeklyLocal([small()], [acct({ seven_day: null })], local), []);
  assert.deepEqual(r.ruleWeeklyLocal(null, null, null), []);
});

test("weekly local: cloud models are not local models", () => {
  const a = [acct({ seven_day: win(90) })];
  assert.deepEqual(
    r.ruleWeeklyLocal([small()], a, [{ id: "glm-4.6:cloud" }, { id: "x-cloud" }]),
    []
  );
  const [s] = r.ruleWeeklyLocal([small()], a, [{ id: "glm-4.6:cloud" }, { id: "qwen3:8b" }]);
  assert.equal(s.params.model, "qwen3:8b");
});

test("five hour: 84 no, 85 yes with an api account", () => {
  const api = acct({ id: "api-1", kind: "api", ownerIsMe: false, active: false });
  assert.deepEqual(r.ruleFiveHourSwitch([acct({ five_hour: win(84) }), api]), []);
  const [s] = r.ruleFiveHourSwitch([acct({ five_hour: win(85) }), api]);
  assert.equal(s.params.to, "api-1");
  assert.equal(s.params.provider, "claude");
  assert.deepEqual(s.audience, ["owner"]);
  assert.equal(s.titleKey, "suggestions.fiveHourSwitch");
});

test("five hour: never another person's subscription, nor another provider", () => {
  const hot = acct({ five_hour: win(95) });
  const other = acct({ id: "o", ownerIsMe: false, active: false });
  assert.deepEqual(r.ruleFiveHourSwitch([hot, other]), []);
  const mine = acct({ id: "m", ownerIsMe: true, active: false });
  assert.equal(r.ruleFiveHourSwitch([hot, other, mine])[0].params.to, "m");
  const foreign = acct({ id: "f", provider: "codex", kind: "api", active: false });
  assert.deepEqual(r.ruleFiveHourSwitch([hot, foreign]), []);
  assert.deepEqual(r.ruleFiveHourSwitch([acct({ five_hour: null }), mine]), []);
  assert.deepEqual(r.ruleFiveHourSwitch(undefined), []);
});

const fnd = (owner, kind) => ({ owner, taskId: "1", kind, at: "2026-12-06T08:00:00Z" });

test("repeat finding: 2 no, 3 yes, 4 changes signature", () => {
  assert.deepEqual(r.ruleRepeatFinding([fnd("a", "hata"), fnd("a", "hata")]), []);
  const three = [fnd("a", "hata"), fnd("a", "hata"), fnd("a", "hata")];
  const [s] = r.ruleRepeatFinding(three);
  assert.equal(s.params.count, 3);
  assert.equal(s.id, "repeat-finding:a/hata");
  assert.deepEqual(s.audience, ["owner"]);
  assert.equal(s.titleKey, "suggestions.repeatFinding");
  assert.equal(r.ruleRepeatFinding([...three, fnd("a", "hata")])[0].signature, "4");
});

test("repeat finding: mixed kinds, null owner, empty input", () => {
  assert.deepEqual(
    r.ruleRepeatFinding([fnd("a", "hata"), fnd("a", "hata"), fnd("a", "stil"), fnd("a", "stil")]),
    []
  );
  assert.deepEqual(
    r.ruleRepeatFinding([fnd(null, "hata"), fnd(null, "hata"), fnd(null, "hata")]),
    []
  );
  assert.deepEqual(r.ruleRepeatFinding([]), []);
  assert.deepEqual(r.ruleRepeatFinding(null), []);
});
