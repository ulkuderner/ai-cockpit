/**
 * @file Pure suggestion rules: facts in, dismissible cards out (nothing is applied automatically).
 * @author Caglar Ulkuderner
 */

const DEFAULT_THRESHOLDS = {
  fixRounds: 2,
  weeklyPct: 70,
  smallEstMs: 30 * 60_000,
  fiveHourPct: 85,
  repeatFindings: 3,
};

// Coarse model ladder; matched as a substring of the model name.
const MODEL_LADDER = ["haiku", "sonnet", "opus"];

const ACTIVE_STATES = ["mine", "taken", "review"];

const list = (x) => (Array.isArray(x) ? x.filter((i) => i && typeof i === "object") : []);
const card = (rule, subject, audience, titleKey, params, signature) => ({
  id: `${rule}:${subject}`,
  rule,
  subject: String(subject),
  audience,
  titleKey,
  params,
  signature: String(signature),
});

/** Rule 1: a task needed several fix rounds; suggest the next model on the ladder. */
function ruleFixRounds(tasks, t = DEFAULT_THRESHOLDS) {
  const out = [];
  for (const task of list(tasks)) {
    const rounds = task.fixRounds;
    if (typeof rounds !== "number" || rounds < t.fixRounds) continue;
    if (!ACTIVE_STATES.includes(task.state)) continue;
    const name = typeof task.model === "string" ? task.model.toLowerCase() : "";
    const at = MODEL_LADDER.findIndex((m) => name.includes(m));
    if (at === MODEL_LADDER.length - 1) continue;
    const to = at >= 0 ? MODEL_LADDER[at + 1] : null;
    out.push(
      card(
        "fix-rounds",
        task.id,
        ["owner"],
        "suggestions.fixRounds",
        {
          task: task.id,
          rounds,
          from: task.model ?? null,
          to,
        },
        rounds
      )
    );
  }
  return out;
}

/** Rule 5: a task nobody touched for a long while; owner and leader both see it. */
function ruleStaleTask(tasks) {
  return list(tasks)
    .filter((task) => task.stale === true)
    .map((task) =>
      card(
        "stale-task",
        task.id,
        ["owner", "leader"],
        "suggestions.staleTask",
        { task: task.id, owner: task.owner ?? null, lastActivityAt: task.lastActivityAt ?? null },
        task.lastActivityAt ?? ""
      )
    );
}

module.exports = { DEFAULT_THRESHOLDS, MODEL_LADDER, ruleFixRounds, ruleStaleTask };
