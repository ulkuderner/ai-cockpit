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

const isCloudModel = (id) => /(:cloud|-cloud)$/i.test(id);
const num = (w) => (w && typeof w.used_percent === "number" ? w.used_percent : null);

/** Small = estimated short and exactly one concrete file; an unknown file set is never small. */
function isSmall(task, t) {
  const area = Array.isArray(task.area) ? task.area : [];
  return (
    typeof task.estimate_ms === "number" &&
    task.estimate_ms <= t.smallEstMs &&
    area.length === 1 &&
    typeof area[0] === "string" &&
    !/[*?[]/.test(area[0])
  );
}

/** Rule 2: weekly subscription limit is nearly used; small tasks could run on a local model. */
function ruleWeeklyLocal(tasks, accounts, localModels, t = DEFAULT_THRESHOLDS) {
  const local = list(localModels).filter((m) => typeof m.id === "string" && !isCloudModel(m.id));
  if (!local.length) return [];
  const acct = list(accounts).find(
    (a) => a.active === true && a.kind === "subscription" && (num(a.seven_day) ?? -1) >= t.weeklyPct
  );
  if (!acct) return [];
  return list(tasks)
    .filter((task) => ["mine", "taken"].includes(task.state) && isSmall(task, t))
    .map((task) =>
      card(
        "weekly-local",
        task.id,
        ["owner"],
        "suggestions.weeklyLocal",
        { task: task.id, model: local[0].id, percent: num(acct.seven_day) },
        acct.seven_day.resets_at
      )
    );
}

/** Rule 3: 5-hour window nearly used; offer another account of the same provider (never someone else's subscription). */
function ruleFiveHourSwitch(accounts, t = DEFAULT_THRESHOLDS) {
  const all = list(accounts);
  const out = [];
  for (const a of all) {
    if (a.active !== true || a.kind !== "subscription" || (num(a.five_hour) ?? -1) < t.fiveHourPct)
      continue;
    const to = all.find(
      (c) =>
        c !== a &&
        c.active !== true &&
        c.provider === a.provider &&
        (c.kind === "api" || (c.kind === "subscription" && c.ownerIsMe === true))
    );
    if (!to) continue;
    out.push(
      card(
        "five-hour-switch",
        a.provider,
        ["owner"],
        "suggestions.fiveHourSwitch",
        { provider: a.provider, percent: num(a.five_hour), to: to.id },
        a.five_hour.resets_at
      )
    );
  }
  return out;
}

/** Rule 4: the same kind of reviewer finding keeps coming back for one person; card for that person only. */
function ruleRepeatFinding(findings, t = DEFAULT_THRESHOLDS) {
  const groups = new Map();
  for (const f of list(findings)) {
    if (typeof f.owner !== "string" || !f.owner || typeof f.kind !== "string" || !f.kind) continue;
    const key = JSON.stringify([f.owner, f.kind]);
    const g = groups.get(key) || { owner: f.owner, kind: f.kind, count: 0 };
    g.count += 1;
    groups.set(key, g);
  }
  return [...groups.values()]
    .filter((g) => g.count >= t.repeatFindings)
    .map((g) =>
      card(
        "repeat-finding",
        `${g.owner}/${g.kind}`,
        ["owner"],
        "suggestions.repeatFinding",
        { owner: g.owner, kind: g.kind, count: g.count },
        g.count
      )
    );
}

/** Rule 6: Headroom learn found patterns worth writing into the project's context file (applied only on consent). */
function ruleHeadroomLearn(results) {
  return list(results)
    .filter((r) => Array.isArray(r.recommendations) && r.recommendations.length > 0)
    .map((r) =>
      card(
        "headroom-learn",
        r.project,
        ["owner"],
        "suggestions.headroomLearn",
        {
          project: r.project,
          count: r.recommendations.length,
          first: String(r.recommendations[0]),
          items: r.recommendations.map(String),
        },
        r.at ?? ""
      )
    );
}

module.exports = {
  ruleHeadroomLearn,
  DEFAULT_THRESHOLDS,
  MODEL_LADDER,
  ruleFixRounds,
  ruleStaleTask,
  ruleWeeklyLocal,
  ruleFiveHourSwitch,
  ruleRepeatFinding,
};
