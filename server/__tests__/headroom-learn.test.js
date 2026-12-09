/**
 * @file Tests for Headroom learn: dry-run output to recommendations, no --apply on dry runs, model-missing skip, consented apply, once per flow run, and the suggestion rule.
 * @author Caglar Ulkuderner
 */

const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "hr-learn-"));
process.env.AI_COCKPIT_HOME = root;
const learn = require("../lib/headroom/learn");
const rules = require("../lib/suggestions/rules");
after(() => fs.rmSync(root, { recursive: true, force: true }));

const DRY = `Detected agents: Claude Code
============================================================
[claude] app
Path: /p/app
============================================================
  Recommendations: 2

  [WOULD WRITE] /p/app/CLAUDE.local.md
  ──────────────────────────────────────────────────
  ## Headroom Learned Patterns
  - Run tests with npm run test:server, not npm test.
  - Read big PDFs once and grep the text.
  ──────────────────────────────────────────────────

  Dry run — use --apply to write.
`;

const fakeExec = (stdout, code = 0) => {
  const calls = [];
  const fn = async (args) => {
    calls.push(args);
    return { code, stdout };
  };
  fn.calls = calls;
  return fn;
};

test("dryRun parses the would-write bullets and never passes --apply", async () => {
  const exec = fakeExec(DRY);
  const r = await learn.dryRun({ project: "/p/app", model: "claude-haiku-5-5", execImpl: exec });
  assert.deepEqual(r.recommendations, [
    "Run tests with npm run test:server, not npm test.",
    "Read big PDFs once and grep the text.",
  ]);
  assert.ok(!exec.calls[0].includes("--apply"));
  assert.deepEqual(exec.calls[0].slice(-4), ["--project", "/p/app", "--model", "claude-haiku-5-5"]);
  const noModel = fakeExec(DRY);
  await learn.dryRun({ project: "/p/app", execImpl: noModel });
  assert.ok(!noModel.calls[0].includes("--model"));
});

test("a missing model is a skip, not a card", async () => {
  const r = await learn.dryRun({
    project: "/p/app",
    execImpl: fakeExec("Error: No LLM API key found. Set ANTHROPIC_API_KEY", 1),
  });
  assert.deepEqual(r, { project: "/p/app", skipped: "model-yok" });
});

test("apply writes exactly the stored, shown recommendations; no model re-run", async () => {
  const proj = fs.mkdtempSync(path.join(root, "proj-"));
  fs.writeFileSync(path.join(proj, "CLAUDE.local.md"), "# Mine\nkeep me\n");
  learn.remember({
    project: proj,
    recommendations: ["Use npm run test:server.", "Read PDFs once."],
  });
  const sig = learn.results().find((r) => r.project === proj).at;
  const exec = fakeExec("");
  await assert.rejects(learn.apply({ project: proj, execImpl: exec }), (e) => e.status === 428);
  await assert.rejects(
    learn.apply({ project: proj, confirm: true, signature: "stale" }),
    (e) => e.status === 409
  );
  await learn.apply({ project: proj, confirm: true, signature: sig, execImpl: exec });
  assert.equal(exec.calls.length, 0);
  const text = fs.readFileSync(path.join(proj, "CLAUDE.local.md"), "utf8");
  assert.ok(text.startsWith("# Mine\nkeep me\n"));
  assert.match(text, /- Use npm run test:server\.\n- Read PDFs once\./);
  learn.remember({ project: proj, recommendations: ["Only this."] });
  await learn.apply({
    project: proj,
    confirm: true,
    signature: learn.results().find((r) => r.project === proj).at,
  });
  const again = fs.readFileSync(path.join(proj, "CLAUDE.local.md"), "utf8");
  assert.equal((again.match(/ai-cockpit:headroom-learn >>>/g) || []).length, 1);
  assert.doesNotMatch(again, /Read PDFs once/);
  assert.equal(
    learn.results().some((r) => r.project === proj),
    false
  );
  await assert.rejects(learn.apply({ project: proj, confirm: true }), (e) => e.status === 404);
  assert.equal(fs.readdirSync(proj).filter((f) => f !== "CLAUDE.local.md").length, 0);
});

test("apply refuses a symlinked CLAUDE.local.md", async () => {
  const proj = fs.mkdtempSync(path.join(root, "proj-"));
  const target = path.join(root, "elsewhere.txt");
  fs.writeFileSync(target, "x");
  fs.symlinkSync(target, path.join(proj, "CLAUDE.local.md"));
  learn.remember({ project: proj, recommendations: ["a"] });
  const sig = learn.results().find((r) => r.project === proj).at;
  await assert.rejects(
    learn.apply({ project: proj, confirm: true, signature: sig }),
    (e) => e.status === 409
  );
  assert.equal(fs.readFileSync(target, "utf8"), "x");
});

test("afterFlow runs once per flow run and stores the result", async () => {
  const exec = fakeExec(DRY);
  const a = await learn.afterFlow({
    runId: "r1",
    repo: "/p/app",
    execImpl: exec,
    mainRepo: (p) => p,
  });
  const b = await learn.afterFlow({
    runId: "r1",
    repo: "/p/app",
    execImpl: exec,
    mainRepo: (p) => p,
  });
  assert.equal(exec.calls.length, 1);
  assert.equal(a.recommendations.length, 2);
  assert.equal(b, null);
  assert.ok(learn.results().some((r) => r.project === "/p/app"));
});

test("ruleHeadroomLearn makes one card per project with recommendations", () => {
  const cards = rules.ruleHeadroomLearn([
    { project: "/p/app", recommendations: ["a", "b"], at: "2026-12-09T10:00:00Z" },
    { project: "/p/empty", recommendations: [], at: "x" },
  ]);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].rule, "headroom-learn");
  assert.equal(cards[0].titleKey, "suggestions.headroomLearn");
  assert.deepEqual(cards[0].params, { project: "/p/app", count: 2, first: "a", items: ["a", "b"] });
  assert.equal(cards[0].signature, "2026-12-09T10:00:00Z");
});

test("produce() turns stored learn results into cards", () => {
  const inputs = require("../lib/suggestions/inputs");
  const cards = inputs.produce({ learn: [{ project: "/p/x", recommendations: ["a"], at: "t" }] });
  assert.ok(cards.some((c) => c.rule === "headroom-learn"));
});

test("POST /learn/apply without confirm is 428 with the file it would write", async () => {
  const express = require("express");
  const router = require("../routes/headroom");
  const app = express();
  app.use(express.json());
  app.use("/api/headroom", router);
  const server = await new Promise((r) => {
    const s = app.listen(0, "127.0.0.1", () => r(s));
  });
  const base = `http://127.0.0.1:${server.address().port}/api/headroom`;
  const res = await fetch(`${base}/learn/apply`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: base.replace(/\/api.*/, "") },
    body: JSON.stringify({ project: root }),
  });
  const bad = await fetch(`${base}/learn/apply`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: base.replace(/\/api.*/, "") },
    body: JSON.stringify({ project: "relative/dir", confirm: true }),
  });
  server.close();
  assert.equal(res.status, 428);
  assert.deepEqual((await res.json()).writes, [path.join(root, "CLAUDE.local.md")]);
  assert.equal(bad.status, 400);
});
