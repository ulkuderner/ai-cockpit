/**
 * @file Tests for attaching task costs to plan screen tasks through their issue marker.
 * @author Caglar Ulkuderner
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parsePlan } = require("../lib/plan");
const { attachPlanCosts } = require("../routes/plan");

const planMarkdown = [
  "# Plan",
  "",
  "### Task 1: Linked",
  "<!-- issue:#12 -->",
  "body",
  "",
  "### Task 2: Not linked",
  "body",
  "",
].join("\n");

test("plan tasks with an issue marker get that issue's cost, others none", () => {
  const built = { phases: parsePlan(planMarkdown) };
  const out = attachPlanCosts(built, planMarkdown, (n) =>
    n === 12 ? { cost_usd: 2, sessions: 1, duration_ms: 1, unpriced: false } : null
  );
  const tasks = out.phases.flatMap((p) => p.tasks);
  assert.equal(tasks.length, 2);
  assert.equal(tasks[0].cost.cost_usd, 2);
  assert.equal(tasks[1].cost, null);
});

test("a marked task whose issue has no cost info gets null", () => {
  const built = { phases: parsePlan(planMarkdown) };
  const out = attachPlanCosts(built, planMarkdown, () => null);
  assert.equal(out.phases[0].tasks[0].cost, null);
});
