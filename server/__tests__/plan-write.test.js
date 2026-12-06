/**
 * @file Tests for safe plan-file and SDD-ledger writes: ticking only the named task, CRLF kept, symlink and outside paths refused, concurrent edits refused, ledger append idempotent.
 * @author Caglar Ulkuderner
 */

const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { tickPlanTask, appendLedger, openBoxes } = require("../lib/plan-write");
const { readLedger } = require("../lib/plan");

const sandbox = [];
after(() => sandbox.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const symlinks =
  process.platform === "win32" ? { skip: "symlinks need privileges on Windows" } : {};

const PLAN =
  "# Plan\r\n\r\n### Task 1: Bir\r\n<!-- issue:#7 -->\r\n- [ ] a\r\n- [x] b\r\n- [ ] c\r\n\r\n### Task 2: İki\r\n- [ ] d\r\n";

function fresh(plan = PLAN) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "plan-write-")));
  sandbox.push(dir);
  const root = path.join(dir, "repo");
  fs.mkdirSync(path.join(root, "docs"), { recursive: true });
  const planFile = path.join(root, "docs", "plan.md");
  fs.writeFileSync(planFile, plan);
  return { dir, root, planFile };
}

test("ticks only the open boxes of the named task and keeps CRLF", () => {
  const { root, planFile } = fresh();
  fs.chmodSync(planFile, 0o640);
  assert.equal(openBoxes({ root, planFile, id: "1" }), 2);
  assert.deepEqual(tickPlanTask({ root, planFile, id: "1" }), { changed: true, ticked: 2 });
  const text = fs.readFileSync(planFile, "utf8");
  assert.equal(text, PLAN.replace("- [ ] a", "- [x] a").replace("- [ ] c", "- [x] c"));
  assert.equal(fs.statSync(planFile).mode & 0o777, 0o640);
  assert.deepEqual(fs.readdirSync(path.dirname(planFile)), ["plan.md"]);
  assert.deepEqual(tickPlanTask({ root, planFile, id: "1" }), { changed: false, ticked: 0 });
  assert.throws(() => tickPlanTask({ root, planFile, id: "9" }), { code: "NO_SECTION" });
});

test("a plan with LF endings stays LF", () => {
  const { root, planFile } = fresh("### Task 1: Bir\n- [ ] a\n");
  tickPlanTask({ root, planFile, id: "1" });
  assert.equal(fs.readFileSync(planFile, "utf8"), "### Task 1: Bir\n- [x] a\n");
});

test("refuses a symlinked plan and one outside the root", symlinks, () => {
  const { dir, root, planFile } = fresh();
  const link = path.join(root, "docs", "link.md");
  fs.symlinkSync(planFile, link);
  assert.throws(() => tickPlanTask({ root, planFile: link, id: "1" }), { code: "UNSAFE_PATH" });
  const outside = path.join(dir, "outside.md");
  fs.writeFileSync(outside, PLAN);
  assert.throws(() => tickPlanTask({ root, planFile: outside, id: "1" }), {
    code: "UNSAFE_PATH",
  });
  // a directory component that leads outside
  fs.symlinkSync(dir, path.join(root, "out"));
  assert.throws(
    () => tickPlanTask({ root, planFile: path.join(root, "out", "outside.md"), id: "1" }),
    {
      code: "UNSAFE_PATH",
    }
  );
  assert.equal(fs.readFileSync(outside, "utf8"), PLAN);
});

test("refuses to overwrite a file that changed after it was read", () => {
  const { root, planFile } = fresh();
  assert.throws(
    () =>
      tickPlanTask({
        root,
        planFile,
        id: "1",
        beforeWrite: () => fs.appendFileSync(planFile, "\nedit"),
      }),
    { code: "CHANGED" }
  );
  assert.ok(fs.readFileSync(planFile, "utf8").endsWith("\nedit"));
  assert.equal((fs.readFileSync(planFile, "utf8").match(/\[x\]/g) || []).length, 1);
  assert.deepEqual(fs.readdirSync(path.dirname(planFile)), ["plan.md"]);
});

test("ledger: creates a run, appends once, readLedger reports it done", () => {
  const { root, planFile } = fresh();
  const now = new Date(2026, 11, 6, 9, 5);
  const a = appendLedger({ root, planFile, id: "1", note: "#7", now });
  assert.equal(a.changed, true);
  assert.match(fs.readFileSync(a.file, "utf8"), /^- 6 Dec 09:05: Task 1: complete \(#7\)\n$/);
  assert.match(a.file, /2026-12-0\d-plan[\\/]progress\.md$/);
  assert.ok(readLedger(root, planFile).done.has("1"));
  assert.equal(appendLedger({ root, planFile, id: "1", now }).changed, false);
  // a second task joins the same run and a missing final newline is repaired
  fs.writeFileSync(a.file, fs.readFileSync(a.file, "utf8").trimEnd());
  const b = appendLedger({ root, planFile, id: "2", now });
  assert.equal(b.file, a.file);
  assert.equal(fs.readFileSync(a.file, "utf8").split("\n").filter(Boolean).length, 2);
  assert.deepEqual(readLedger(root, planFile).done, new Set(["1", "2"]));
});

test("ledger: uses the existing run that points at the plan", () => {
  const { root, planFile } = fresh();
  const run = path.join(root, ".superpowers", "sdd", "old-run");
  fs.mkdirSync(run, { recursive: true });
  fs.writeFileSync(path.join(run, "plan-path"), "docs/plan.md\n");
  fs.writeFileSync(path.join(run, "progress.md"), "- 1 Dec 10:00: Task 1: dispatched\n");
  const r = appendLedger({ root, planFile, id: "1" });
  assert.equal(r.file, path.join(run, "progress.md"));
  assert.ok(readLedger(root, planFile).done.has("1"));
});

test(
  "ledger: a symlinked .superpowers or run directory leading outside is refused",
  symlinks,
  () => {
    const a = fresh();
    const outside = path.join(a.dir, "elsewhere");
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(a.root, ".superpowers"));
    assert.throws(() => appendLedger({ root: a.root, planFile: a.planFile, id: "1" }), {
      code: "UNSAFE_PATH",
    });
    assert.deepEqual(fs.readdirSync(outside), []);

    const b = fresh();
    const out2 = path.join(b.dir, "elsewhere");
    fs.mkdirSync(out2);
    fs.writeFileSync(path.join(out2, "plan-path"), "docs/plan.md\n");
    fs.mkdirSync(path.join(b.root, ".superpowers", "sdd"), { recursive: true });
    fs.symlinkSync(out2, path.join(b.root, ".superpowers", "sdd", "run"));
    assert.throws(() => appendLedger({ root: b.root, planFile: b.planFile, id: "1" }), {
      code: "UNSAFE_PATH",
    });
    assert.equal(fs.existsSync(path.join(out2, "progress.md")), false);
  }
);

test("ledger: a planted symlink at progress.md or plan-path is refused", symlinks, () => {
  const now = new Date("2026-12-06T09:05:00");
  // existing run whose progress.md is a link to a file outside the run
  const a = fresh();
  const victim = path.join(a.root, "victim.txt");
  fs.writeFileSync(victim, "keep\n");
  const run = path.join(a.root, ".superpowers", "sdd", "run");
  fs.mkdirSync(run, { recursive: true });
  fs.writeFileSync(path.join(run, "plan-path"), path.relative(a.root, a.planFile) + "\n");
  fs.symlinkSync(victim, path.join(run, "progress.md"));
  assert.throws(() => appendLedger({ root: a.root, planFile: a.planFile, id: "1", now }), {
    code: "UNSAFE_PATH",
  });
  assert.equal(fs.readFileSync(victim, "utf8"), "keep\n");

  // the run directory a new ledger would use already holds a plan-path link
  const b = fresh();
  const victim2 = path.join(b.root, "victim.txt");
  fs.writeFileSync(victim2, "keep\n");
  const dir = path.join(
    b.root,
    ".superpowers",
    "sdd",
    `${now.toISOString().slice(0, 10)}-${path.basename(b.planFile, ".md")}`
  );
  fs.mkdirSync(dir, { recursive: true });
  fs.symlinkSync(victim2, path.join(dir, "plan-path"));
  assert.throws(() => appendLedger({ root: b.root, planFile: b.planFile, id: "1", now }), {
    code: "UNSAFE_PATH",
  });
  assert.equal(fs.readFileSync(victim2, "utf8"), "keep\n");
});
