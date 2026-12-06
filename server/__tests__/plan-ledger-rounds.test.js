/**
 * @file Tests that readLedger reports the highest SDD fix round per task.
 * @author Caglar Ulkuderner
 */
const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { readLedger } = require("../lib/plan");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "ledger-rounds-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));

test("fixRounds keeps the highest round per task", () => {
  const run = path.join(root, ".superpowers", "sdd", "run1");
  fs.mkdirSync(run, { recursive: true });
  const planFile = path.join(root, "plan.md");
  fs.writeFileSync(path.join(run, "plan-path"), planFile);
  fs.writeFileSync(
    path.join(run, "progress.md"),
    [
      "Task 3a: dispatched",
      "Task 3a: fix round 1/5 (3 addressed)",
      "Task 3a: fix round 2/5",
      "- 5 Nov 02:31: Task 3a: fix round 1/5",
      "Task 4: complete",
    ].join("\n")
  );
  const l = readLedger(root, planFile);
  assert.equal(l.fixRounds.get("3a"), 2);
  assert.equal(l.fixRounds.has("4"), false);
  assert.equal(l.found, true);
});

test("no ledger: empty fixRounds, found false", () => {
  const l = readLedger(path.join(root, "nope"), path.join(root, "plan.md"));
  assert.equal(l.fixRounds.size, 0);
  assert.equal(l.found, false);
});
