/**
 * @file Collects plain facts for the suggestion rules from the cockpit's own modules and evaluates the rules.
 * @author Caglar Ulkuderner
 */
const rules = require("./rules");
const store = require("./store");
const { branchTask, readLedger } = require("../plan");

const list = (x) => (Array.isArray(x) ? x : []);

/** Board tasks to rule facts. Plan id comes from the branch; fixRounds/models are looked up by it. */
function tasksFromBoard(board, fixRounds, models) {
  return list(board && board.tasks).map((t) => {
    const planId = typeof t.branch === "string" ? branchTask(t.branch) : null;
    const key = planId ? planId.replace(/^t/, "") : null;
    return {
      id: planId || String(t.number),
      owner: list(t.assignees)[0] || null,
      state: t.state,
      estimate_ms: typeof t.estimate_ms === "number" ? t.estimate_ms : null,
      area: list(t.area),
      fixRounds: key && fixRounds instanceof Map && fixRounds.has(key) ? fixRounds.get(key) : null,
      model: (planId && models instanceof Map && models.get(planId)) || t.cost?.model || null,
      stale: t.stale === true,
      lastActivityAt: t.last_activity_at ?? null,
    };
  });
}

/** Fallback when no registry: one active subscription account per provider that reports limits. */
function accountsFromLimits(limits) {
  return Object.entries(limits || {})
    .filter(([, l]) => l && typeof l === "object")
    .map(([provider, l]) => ({
      id: `sub:${provider}`,
      provider,
      kind: "subscription",
      ownerIsMe: true,
      active: true,
      five_hour: l.five_hour ?? null,
      seven_day: l.seven_day ?? null,
    }));
}

const KINDS = { api_key: "api", subscription: "subscription", local: "local" };
// Registry providers are free text; map vendor names onto the limit-source provider names.
const PROVIDER_ALIAS = { anthropic: "claude", openai: "codex" };

/** Registry accounts (D2) to rule facts. A subscription found on this machine is the user's own. */
function accountsFromRegistry(accounts, limits) {
  return list(accounts)
    .filter((a) => a && KINDS[a.type])
    .map((a) => {
      const kind = KINDS[a.type];
      const sub = kind === "subscription";
      const provider = PROVIDER_ALIAS[String(a.provider).toLowerCase()] || a.provider;
      const l = sub && limits ? limits[a.provider] : null;
      return {
        id: a.id,
        provider,
        kind,
        ownerIsMe: true,
        active: sub,
        five_hour: (l && l.five_hour) || null,
        seven_day: (l && l.seven_day) || null,
      };
    });
}

/** Discovery result (ollama + lmstudio) to local model ids; Ollama cloud models are not local. */
function localModelsFromDiscovery(d) {
  const ollama = list(d && d.ollama && d.ollama.models)
    .filter((m) => m && !m.cloud && m.name)
    .map((m) => ({ id: m.name }));
  const lm = list(d && d.lmstudio && d.lmstudio.models)
    .filter((m) => m && m.id)
    .map((m) => ({ id: m.id }));
  return [...ollama, ...lm];
}

/**
 * Review records (D4) to findings; the owner is the task's first assignee on the board.
 * With `me`, only my own findings are kept: a repeat-finding card is for its owner alone.
 */
function findingsFromReviews(records, boardTasks, me) {
  const owners = new Map(list(boardTasks).map((t) => [t.number, list(t.assignees)[0] || null]));
  const out = [];
  for (const rec of list(records)) {
    for (const f of list(rec && rec.review && rec.review.findings)) {
      if (!f || typeof f.type !== "string") continue;
      const owner = owners.get(rec.number) ?? null;
      if (me !== undefined && owner !== me) continue;
      out.push({
        owner,
        taskId: String(rec.number),
        kind: f.type,
        at: rec.at ?? null,
      });
    }
  }
  return out;
}

/** Each source on its own: a failing one yields its empty default and never breaks the others. */
async function attempt(fn, empty) {
  try {
    return (await fn()) ?? empty;
  } catch {
    return empty;
  }
}

/** `deps` replaces a source with ready facts (tests); a key left out is read from the real module. */
async function collect(deps = {}) {
  const community = require("../community");
  const cfg = await attempt(() => community.readConfig(), null);
  const board = await attempt(() => (cfg ? community.board(cfg, []) : null), null);
  const rounds = await attempt(() => {
    if (!cfg || !cfg.planFile) return new Map();
    const path = require("path");
    return readLedger(cfg.localPath, path.resolve(cfg.localPath, cfg.planFile)).fixRounds;
  }, new Map());
  const tasks = deps.tasks !== undefined ? deps.tasks : tasksFromBoard(board, rounds, deps.models);
  const accounts =
    deps.accounts !== undefined
      ? deps.accounts
      : await attempt(() => {
          const limits = require("../usage-limits").getLimits();
          const reg = accountsFromRegistry(require("../model-registry").listAccounts(), limits);
          return reg.length ? reg : accountsFromLimits(limits);
        }, []);
  const localModels =
    deps.localModels !== undefined
      ? deps.localModels
      : await attempt(
          async () => localModelsFromDiscovery(await require("../local-models").discoverAll()),
          []
        );
  const findings =
    deps.findings !== undefined
      ? deps.findings
      : await attempt(
          () =>
            cfg && board
              ? findingsFromReviews(community.listReviews(cfg), board.tasks, board.me)
              : [],
          []
        );
  const learn =
    deps.learn !== undefined
      ? deps.learn
      : await attempt(() => require("../headroom/learn").results(), []);
  return { tasks, accounts, localModels, findings, learn };
}

/** Every card the rules produce now, dismissed or not. */
function produce(facts) {
  const f = facts || {};
  return [
    ...rules.ruleFixRounds(f.tasks),
    ...rules.ruleWeeklyLocal(f.tasks, f.accounts, f.localModels),
    ...rules.ruleFiveHourSwitch(f.accounts),
    ...rules.ruleRepeatFinding(f.findings),
    ...rules.ruleStaleTask(f.tasks),
    ...rules.ruleHeadroomLearn(f.learn),
  ];
}

/** Produced cards minus the ones dismissed for their current signature. */
const evaluate = (facts) => produce(facts).filter((s) => !store.isDismissed(s));

/**
 * Local push for newly stale tasks: once per task and last-activity time. No task text is sent, only the task id.
 * `push(title, body, opts)` is injected so tests and index.js choose the transport; `opts.canSee`
 * limits it to users who can see the work board (no board -> unrestricted users only).
 */
async function sweep({ collectImpl = collect, push, boardCfg } = {}) {
  const cards = evaluate(await collectImpl()).filter((s) => s.rule === "stale-task");
  const { canSeeBoard } = require("../scope");
  const cfg = boardCfg !== undefined ? boardCfg : require("../community").readConfig();
  const opts = { canSee: (user) => canSeeBoard(user, cfg) };
  let sent = 0;
  for (const s of cards) {
    if (!store.markNotified(s.id, s.signature)) continue;
    await push(
      "Sahipsiz görev",
      `${s.params.task} numaralı görevde uzun süredir hareket yok.`,
      opts
    );
    sent += 1;
  }
  return sent;
}

module.exports = {
  tasksFromBoard,
  accountsFromLimits,
  accountsFromRegistry,
  localModelsFromDiscovery,
  findingsFromReviews,
  collect,
  produce,
  evaluate,
  sweep,
};
