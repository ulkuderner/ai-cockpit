/**
 * @file run-questions.js
 * @description K6 MCP-facing endpoints, mounted under /api/hooks (hook token if set) and keyed by the
 *   per-run secret: the run's permission tool registers an AskUserQuestion call and long-polls the answers.
 * @author Caglar Ulkuderner
 */
const { Router } = require("express");
const store = require("../lib/run-questions");
const claudeRuns = require("../lib/run-spawner");
const { canSeeRow } = require("../lib/scope");

const router = Router();
const WAIT_MS = 25_000;

router.use("/:runId", (req, res, next) => {
  if (!store.checkKey(req.params.runId, req.get("x-cockpit-run-key"))) {
    return res.status(401).json({ error: { code: "EUNAUTHORIZED", message: "bad run key" } });
  }
  // A per-user agent token acts only on runs in its owner's projects.
  if (req.agentUser && !canSeeRow(req.agentUser, "dashboard_runs", req.params.runId)) {
    return res.status(404).json({ error: { code: "ENOTFOUND", message: "run not found" } });
  }
  next();
});

router.post("/:runId", (req, res) => {
  const body = req.body || {};
  const run = claudeRuns.getRun(req.params.runId);
  try {
    const e = store.register(req.params.runId, {
      toolUseId: body.tool_use_id,
      questions: body.questions,
      sessionId: run && run.sessionId,
      cwd: run && run.cwd,
    });
    res.json({ qid: e.qid });
  } catch (err) {
    res.status(err.status || 400).json({ error: { code: err.code, message: err.message } });
  }
});

router.get("/:runId/:qid", async (req, res) => {
  const ms = Math.min(Math.max(parseInt(req.query.wait, 10) || 0, 0), WAIT_MS);
  const e = await store.wait(req.params.runId, req.params.qid, ms);
  if (!e)
    return res.status(404).json({ error: { code: "ENOTFOUND", message: "question not found" } });
  res.json({ status: e.status, answers: e.status === "resolved" ? store.answersFor(e) : null });
});

module.exports = router;
