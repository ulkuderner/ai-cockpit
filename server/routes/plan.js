/**
 * @file Express router for the AI Cockpit plan view: list configured plans with parsed phases, task status, queue and duration estimates; edit plan list, manual task status and queue order.
 * @author Caglar Ulkuderner
 */

const fs = require("fs");
const path = require("path");
const { Router } = require("express");
const { db } = require("../db");
const { scopeSql, sessionIdScopeSql, cwdAllowed } = require("../lib/scope");
const plan = require("../lib/plan");
const community = require("../lib/community");

const router = Router();

// shortcut: scans every session/agent row each request; add an index or cache if plans get slow with 10k+ sessions.
function loadWork(user) {
  const ps = scopeSql(user, "project_key");
  const asc = sessionIdScopeSql(user, "a.session_id");
  const sessions = db
    .prepare(
      `SELECT id, name, card_prompt_preview, status, started_at, ended_at, cwd, transcript_path FROM sessions WHERE ${ps.sql}`
    )
    .all(...ps.params)
    .map((s) => ({
      id: s.id,
      text: `${s.name || ""}\n${s.card_prompt_preview || ""}`,
      started_at: s.started_at,
      ended_at: s.ended_at,
      live: s.status === "active",
      label: s.name || "Oturum",
      cwd: s.cwd,
      project: s.transcript_path ? path.basename(path.dirname(s.transcript_path)) : null,
    }));
  const agents = db
    .prepare(
      `SELECT a.name, a.task, a.status, a.started_at, a.ended_at, s.cwd
       FROM agents a JOIN sessions s ON s.id = a.session_id WHERE a.type = 'subagent' AND ${asc.sql}`
    )
    .all(...asc.params)
    .map((a) => ({
      text: `${a.name || ""}\n${a.task || ""}`,
      started_at: a.started_at,
      ended_at: a.ended_at,
      live: a.status === "working" || a.status === "waiting",
      label: a.name || "Alt ajan",
      cwd: a.cwd,
    }));
  // User prompts carry most task mentions ("Görev 17a'yı yap"); the card preview keeps only the last two.
  const prompts = db
    .prepare(
      `SELECT e.session_id AS id, group_concat(substr(e.data, 1, 4000), '\n') AS text
       FROM events e WHERE e.event_type = 'UserPromptSubmit' GROUP BY e.session_id`
    )
    .all();
  const byId = new Map(prompts.map((p) => [p.id, p.text]));
  for (const s of sessions) if (byId.has(s.id)) s.text += `\n${byId.get(s.id)}`;
  // Prompts sent to subagents / Cursor / Codex name the task ("Task 17a: ..."): they date the task's start.
  // Zero length on purpose: the orchestrating session spans many tasks, so its time is not this task's.
  const sent = require("../lib/dispatches")
    .list({ limit: 500, scope: scopeSql(user) })
    .items.map((d) => ({
      text: d.prompt,
      started_at: d.at,
      ended_at: d.at,
      live: false,
      label: d.target,
      cwd: d.cwd,
    }));
  return [...sessions, ...agents, ...sent];
}

/** Configured plans whose file lies in a project the user may see. */
const visiblePlans = (state, user) =>
  state.plans.filter((p) => cwdAllowed(user, path.dirname(p.file)));

/** Configured plans plus the ones found in repos agents work in: both accept status and order edits. */
function knownPlan(state, planId, user) {
  if (visiblePlans(state, user).some((p) => p.id === planId)) return true;
  return plan.discoverPlans(loadWork(user), state.plans).plans.some((p) => p.id === planId);
}

/** Adds `cost` to every plan task: its issue's cost through the `<!-- issue:#n -->` marker, else null. */
function attachPlanCosts(builtPlan, markdown, costOf) {
  const issueOf = new Map(plan.parsePlanSections(markdown).map((s) => [s.id, s.issue]));
  for (const phase of builtPlan.phases || [])
    for (const task of phase.tasks) {
      const n = issueOf.get(task.id);
      task.cost = n ? costOf(n) || null : null;
    }
  return builtPlan;
}

/** Costs only come from the community repo; a plan of another repo gets cost null everywhere. */
function withCosts(built) {
  if (built.error) return built;
  let costOf = () => null;
  let markdown = "";
  try {
    markdown = fs.readFileSync(built.file, "utf8");
    const cfg = community.readConfig();
    const real = (p) => fs.realpathSync(p);
    if (
      cfg &&
      cfg.localPath &&
      plan.workRepo(built.file) &&
      real(plan.workRepo(built.file)) === real(cfg.localPath)
    ) {
      const taskCost = require("../lib/task-cost");
      costOf = (n) => {
        try {
          const scope = community.taskScope(cfg, n);
          return taskCost.summarize(taskCost.taskCosts(db, [scope]).get(n));
        } catch {
          return null;
        }
      };
    }
  } catch {
    /* no readable plan or community config: no costs */
  }
  return attachPlanCosts(built, markdown, costOf);
}

router.get("/", (req, res) => {
  const state = plan.readState();
  const work = loadWork(req.user);
  // Plans of other projects agents work in are found on their own; the page asks for the rest.
  const found = plan.discoverPlans(work, state.plans);
  res.json({
    plans: [...visiblePlans(state, req.user), ...found.plans].map((p) =>
      withCosts(plan.buildPlan(p, state, work))
    ),
    unplanned: found.unplanned,
  });
});

// Body: { plans: [{ id?, name, file }] } — file must be an existing absolute .md path.
router.put("/config", (req, res) => {
  const input = Array.isArray(req.body?.plans) ? req.body.plans : null;
  if (!input) return res.status(400).json({ error: "plans dizisi gerekli" });
  const plans = [];
  for (const p of input) {
    const file = typeof p.file === "string" ? p.file.trim() : "";
    if (!path.isAbsolute(file) || !file.endsWith(".md") || !fs.existsSync(file)) {
      return res.status(400).json({ error: `Geçersiz plan dosyası: ${file || "(boş)"}` });
    }
    const name = (typeof p.name === "string" && p.name.trim()) || path.basename(file, ".md");
    const id = (typeof p.id === "string" && p.id) || name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    plans.push({ id, name, file });
  }
  const state = plan.readState();
  state.plans = plans;
  plan.writeState(state);
  res.json({ plans });
});

router.patch("/:planId/tasks/:taskId", (req, res) => {
  const { planId, taskId } = req.params;
  const status = req.body?.status;
  if (!plan.STATUSES.has(status))
    return res.status(400).json({ error: "status: todo | done | blocked" });
  const state = plan.readState();
  if (!knownPlan(state, planId, req.user)) return res.status(404).json({ error: "plan yok" });
  state.tasks[planId] = state.tasks[planId] || {};
  if (status === "todo") delete state.tasks[planId][taskId];
  else state.tasks[planId][taskId] = { status, at: new Date().toISOString() };
  plan.writeState(state);
  res.json({ ok: true });
});

// Body: { order: ["17a", "15c", ...] }
router.put("/:planId/order", (req, res) => {
  const order = req.body?.order;
  if (!Array.isArray(order) || !order.every((x) => typeof x === "string")) {
    return res.status(400).json({ error: "order dizisi gerekli" });
  }
  const state = plan.readState();
  if (!knownPlan(state, req.params.planId, req.user))
    return res.status(404).json({ error: "plan yok" });
  state.order[req.params.planId] = order.map((x) => x.toLowerCase());
  plan.writeState(state);
  res.json({ ok: true });
});

module.exports = router;
module.exports.attachPlanCosts = attachPlanCosts;
module.exports.loadWork = loadWork;
