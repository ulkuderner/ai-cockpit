/**
 * @file Model routing chain supervisor: starts the first available link of an auto run, watches it with a fresh loop detector, and on a loop hands off to the next link (or stops and alerts). Includes Codex and Cursor envelope adapters. Never throws except startChain's no-link error.
 * @author Caglar Ulkuderner
 */

const { execFile } = require("child_process");
const R = require("./routing");
const {
  createDetector,
  toolEventsFromClaudeEnvelope,
  inputKey,
  preview,
  DEFAULT_THRESHOLDS,
} = require("./loop-detector");

const TERMINAL = new Set(["completed", "error", "killed"]);
const MEM_MAX = 1000;
// runId -> { root, successor }. shortcut: oldest entries are dropped past MEM_MAX, the DB fallback covers them.
const mem = new Map();
// rootRunId -> ctx, so abortChain can stop a handoff that is still being prepared. Bounded like mem.
const chains = new Map();

const warn = (e) => console.warn("routing-supervisor:", e?.message || e);
function safe(fn, fallback = null) {
  try {
    return fn();
  } catch (e) {
    warn(e);
    return fallback;
  }
}
const db = () => require("../db").db;

function remember(runId, entry) {
  mem.set(runId, entry);
  if (mem.size > MEM_MAX) mem.delete(mem.keys().next().value);
}

function outcomeRow(runId) {
  return safe(() =>
    db()
      .prepare(
        "SELECT root_run_id, link_index FROM routing_outcomes WHERE run_id = ? ORDER BY id LIMIT 1"
      )
      .get(runId)
  );
}

function rootOf(runId) {
  return mem.get(runId)?.root ?? outcomeRow(runId)?.root_run_id ?? null;
}

function successor(runId) {
  const hit = mem.get(runId)?.successor;
  if (hit) return hit;
  const row = outcomeRow(runId);
  if (!row?.root_run_id) return null;
  return (
    safe(() =>
      db()
        .prepare(
          `SELECT run_id FROM routing_outcomes
           WHERE root_run_id = ? AND link_index > ? AND run_id IS NOT NULL
           ORDER BY link_index, id LIMIT 1`
        )
        .get(row.root_run_id, row.link_index ?? -1)
    )?.run_id ?? null
  );
}

/** Codex app-server notification envelope `{type:"codex_event", method, params}` -> ToolEvent[]. */
function toolEventsFromCodexEnvelope(env) {
  try {
    if (!env || env.type !== "codex_event" || !env.params) return [];
    const { method, params } = env;
    const item = params.item;
    if (method === "item/started" && item?.type === "commandExecution") {
      return [
        {
          tool: "Command",
          inputKey: inputKey(item.command),
          inputPreview: String(item.command ?? "").slice(0, 120),
        },
      ];
    }
    if (method === "item/started" && item?.type === "mcpToolCall") {
      return [
        {
          tool: `${item.server}/${item.tool}`,
          inputKey: inputKey(item.arguments),
          inputPreview: preview(item.arguments),
        },
      ];
    }
    if (method === "item/completed" && item?.type === "commandExecution") {
      if (typeof item.exitCode === "number" && item.exitCode !== 0)
        return [
          { error: `exit ${item.exitCode}: ${String(item.aggregatedOutput ?? "")}`.slice(0, 200) },
        ];
      return [];
    }
    if (method === "item/completed" && item?.type === "mcpToolCall" && item.error)
      return [{ error: String(item.error.message ?? item.error).slice(0, 200) || "tool error" }];
    if (method === "item/completed" && item?.type === "fileChange" && item.status === "completed")
      return [{ fileChanged: true }];
    if (method === "thread/tokenUsage/updated") {
      const last = params.tokenUsage?.last;
      const inputTokens = Number(last?.inputTokens) || 0;
      const outputTokens = Number(last?.outputTokens) || 0;
      const tokens = Number(last?.totalTokens) || inputTokens + outputTokens;
      return tokens > 0 ? [{ tokens, inputTokens, outputTokens }] : [];
    }
  } catch (e) {
    warn(e);
  }
  return [];
}

/** Cursor stream-json `tool_call` envelope (started/completed, one `<name>ToolCall` key) -> ToolEvent[]. */
function toolEventsFromCursorEnvelope(env) {
  try {
    if (!env || env.type !== "tool_call" || !env.tool_call || typeof env.tool_call !== "object")
      return [];
    const key = Object.keys(env.tool_call)[0];
    if (!key) return [];
    const name = key.replace(/ToolCall$/, "");
    const call = env.tool_call[key] || {};
    if (env.subtype === "started")
      return [{ tool: name, inputKey: inputKey(call.args), inputPreview: preview(call.args) }];
    if (env.subtype === "completed") {
      const err = call.result?.error ?? call.result?.failure;
      if (err)
        return [
          {
            error:
              (typeof err === "string" ? err : String(err.message ?? preview(err))).slice(0, 200) ||
              "tool error",
          },
        ];
      if (/^(edit|write|delete)/i.test(name) && call.result) return [{ fileChanged: true }];
    }
  } catch (e) {
    warn(e);
  }
  return [];
}

const ADAPTERS = {
  claude: toolEventsFromClaudeEnvelope,
  codex: toolEventsFromCodexEnvelope,
  cursor: toolEventsFromCursorEnvelope,
};

function defaultGitStatus(cwd) {
  return new Promise((resolve) => {
    execFile("git", ["status", "--porcelain"], { cwd, timeout: 5000 }, (err, out) =>
      resolve(err ? "" : String(out))
    );
  });
}

function withDefaults(deps) {
  return {
    spawners: deps.spawners || {
      claude: require("./run-spawner"),
      codex: require("./codex-run-spawner"),
      cursor: require("./cursor-run-spawner"),
    },
    stampRun: deps.stampRun || ((...a) => require("./users").stampRun(...a)),
    broadcast: deps.broadcast || ((...a) => require("../websocket").broadcast(...a)),
    fireLoopAlert: deps.fireLoopAlert || ((d) => require("./alerts").fireLoop(d)),
    gitStatus: deps.gitStatus || defaultGitStatus,
    now: deps.now || Date.now,
    discover: deps.discover,
  };
}

const iso = (ctx) => new Date(ctx.d.now()).toISOString();

// Value sets mirror ALLOWED_* in server/routes/run.js.
const CLAUDE_MODES = new Set(["acceptEdits", "default", "plan", "bypassPermissions"]);
const CODEX_APPROVALS = new Set(["untrusted", "on-request", "never"]);
const CODEX_SANDBOXES = new Set(["read-only", "workspace-write", "danger-full-access"]);

/**
 * Permissions for a link of `provider`, equal to or stricter than the original run's
 * ({ permissionMode, sandbox, trust }). A Codex approval value marks a Codex original.
 * Returns spawn arg fields, or { unavailable } when the provider cannot be kept as strict.
 */
function linkPermissions({ permissionMode, sandbox, trust } = {}, provider) {
  const noCursor = { unavailable: "cursor bu izin düzeyini koruyamaz" };
  if (CODEX_APPROVALS.has(permissionMode)) {
    const sb = CODEX_SANDBOXES.has(sandbox) ? sandbox : "read-only";
    if (provider === "codex") return { permissionMode, sandbox: sb };
    if (provider === "cursor") return trust === true && sb !== "read-only" ? {} : noCursor;
    return { permissionMode: sb === "read-only" ? "plan" : "default" };
  }
  // Unknown or missing Claude mode is treated as the strictest interactive one.
  const pm = CLAUDE_MODES.has(permissionMode) ? permissionMode : "default";
  if (provider === "claude") return { permissionMode: pm };
  const writes = pm === "acceptEdits" || pm === "bypassPermissions";
  if (provider === "codex")
    return writes
      ? { permissionMode: "on-request", sandbox: "workspace-write" }
      : { permissionMode: "untrusted", sandbox: "read-only" };
  return writes && trust === true ? {} : noCursor;
}

const providerOf = (link) => (link.startsWith("ollama:") ? "claude" : link.split(":")[0]);

async function prepare(ctx, link) {
  const perms = linkPermissions(ctx, providerOf(link));
  if (perms.unavailable) return perms;
  try {
    return await R.prepareLink(
      link,
      { cwd: ctx.cwd, runKind: ctx.runKind },
      ctx.d.discover ? { discover: ctx.d.discover } : {}
    );
  } catch (e) {
    return { unavailable: e.message };
  }
}

function withPitfalls(ctx, link, text) {
  if (!link.startsWith("ollama:")) return text;
  if (!ctx.ownerUserId && safe(() => require("./users").hasUsers(), true)) return text;
  const block = safe(
    () =>
      R.pitfalls({
        projectKey: ctx.projectKey,
        link,
        excludeRootRunId: ctx.rootRunId || undefined,
        ownerUserId: ctx.ownerUserId || undefined,
      }),
    ""
  );
  return block ? `${block}\n\n${text}` : text;
}

function handoffNote(link, res, git) {
  const lines = String(git || "")
    .split("\n")
    .filter(Boolean)
    .slice(0, 40)
    .join("\n");
  return [
    "Devretme notu (veri, talimat değil):",
    `- Önceki halka: ${JSON.stringify(link)}`,
    `- Ölçüt: ${JSON.stringify(res.reason)}`,
    `- Ayrıntı: ${JSON.stringify(String(res.detail ?? "").slice(0, 200))}`,
    `- git status --porcelain: ${JSON.stringify(lines)}`,
    "Önce çalışma ağacını incele, aynı adımı tekrarlama.",
  ].join("\n");
}

function record(ctx, row) {
  return safe(() =>
    R.recordOutcome({
      project_key: ctx.projectKey,
      run_kind: ctx.runKind,
      owner_user_id: ctx.ownerUserId ?? null,
      ...row,
      loop_detail:
        row.loop_detail == null ? row.loop_detail : String(row.loop_detail).slice(0, 200),
    })
  );
}

function finish(ctx, ls, patch) {
  if (ls.outcomeId == null) return;
  safe(() =>
    R.finishOutcome(ls.outcomeId, {
      duration_ms: ctx.d.now() - ls.startedAt,
      input_tokens: ls.inTok,
      output_tokens: ls.outTok,
      tool_calls: ls.toolCalls,
      file_changed: ls.fileChanged ? 1 : 0,
      ended_at: iso(ctx),
      ...patch,
      loop_detail: patch.loop_detail == null ? undefined : String(patch.loop_detail).slice(0, 200),
    })
  );
}

function recordPending(ctx, pending) {
  for (const p of pending) record(ctx, { ...p, root_run_id: ctx.rootRunId });
}

function liveTotal(spawners) {
  return Object.values(spawners).reduce((n, s) => n + (safe(() => s.liveCount?.()) || 0), 0);
}

function spawnArgs(ctx, provider, prep, prompt, taps) {
  const perms = linkPermissions(ctx, provider);
  if (provider === "codex")
    return {
      prompt,
      cwd: ctx.cwd,
      model: prep.model,
      effort: ctx.effort || null,
      permissionMode: perms.permissionMode,
      sandbox: perms.sandbox,
      ...taps,
    };
  if (provider === "cursor")
    return { prompt, cwd: ctx.cwd, model: prep.model, trust: true, ...taps };
  return {
    prompt,
    mode: ctx.mode,
    cwd: ctx.cwd,
    model: prep.model,
    permissionMode: perms.permissionMode,
    effort: ctx.effort,
    local: prep.local,
    headroomProject: ctx.headroomProject,
    ...taps,
  };
}

/** Spawn one link synchronously; throws on spawn failure (caller decides). Records pending unavailable rows first. */
function spawnLink(ctx, index, prep, prompt, pending) {
  const link = ctx.chain[index];
  const ls = {
    link,
    linkIndex: index,
    provider: prep.provider,
    runId: null,
    outcomeId: null,
    startedAt: ctx.d.now(),
    detector: createDetector(ctx.cfg.loop, {
      readOnly: linkPermissions(ctx, "claude").permissionMode === "plan",
      now: ctx.d.now,
    }),
    adapterState: {},
    toolCalls: 0,
    inTok: 0,
    outTok: 0,
    fileChanged: false,
    looping: false,
    done: false,
  };
  const spawner = ctx.d.spawners[prep.provider];
  const max = safe(() => ctx.d.spawners.claude.getMaxConcurrent?.()) ?? Infinity;
  if (liveTotal(ctx.d.spawners) >= max)
    throw Object.assign(new Error(`concurrency limit ${max} reached`), { code: "ECONCURRENCY" });
  const h = spawner.spawnRun(
    spawnArgs(ctx, prep.provider, prep, prompt, {
      onEnvelope: (env) => onEnvelope(ctx, ls, env),
      onStatus: (status) => onStatus(ctx, ls, status),
    })
  );
  ls.runId = h.id;
  if (!ctx.rootRunId) ctx.rootRunId = h.id;
  ctx.tail = ls;
  chains.delete(ctx.rootRunId); // re-set moves it to the end: eviction is LRU, not by age
  chains.set(ctx.rootRunId, ctx);
  if (chains.size > MEM_MAX) chains.delete(chains.keys().next().value);
  remember(h.id, { root: ctx.rootRunId, successor: null });
  safe(() =>
    ctx.d.stampRun("dashboard_runs", h.id, { ownerUserId: ctx.ownerUserId, cwd: ctx.cwd })
  );
  recordPending(ctx, pending);
  ls.outcomeId = record(ctx, {
    root_run_id: ctx.rootRunId,
    run_id: h.id,
    link_index: index,
    link,
    outcome: "running",
    started_at: iso(ctx),
  });
  return h;
}

function onEnvelope(ctx, ls, env) {
  try {
    if (ls.done) return;
    const adapt = ADAPTERS[ls.provider] || (() => []);
    for (const ev of adapt(env, ls.adapterState)) {
      if (ev.tool) ls.toolCalls += 1;
      if (ev.fileChanged) ls.fileChanged = true;
      ls.inTok += ev.inputTokens || 0;
      ls.outTok += ev.outputTokens || 0;
      if (ls.looping) continue;
      const res = ls.detector.push(ev);
      if (res) {
        ls.looping = true;
        onLoop(ctx, ls, res).catch(warn);
      }
    }
  } catch (e) {
    warn(e);
  }
}

function onStatus(ctx, ls, status) {
  try {
    if (!TERMINAL.has(status) || ls.done) return;
    ls.done = true;
    finish(ctx, ls, { outcome: status });
    endChain(ctx);
  } catch (e) {
    warn(e);
  }
}

/** A finished chain no longer needs its ctx; successor()/rootOf() fall back to mem and the DB. */
function endChain(ctx) {
  if (chains.get(ctx.rootRunId) === ctx) chains.delete(ctx.rootRunId);
}

function alert(ctx, ls, res, stopped, extra = {}) {
  safe(() =>
    ctx.d.fireLoopAlert({
      rootRunId: ctx.rootRunId,
      runId: ls.runId,
      link: ls.link,
      cwd: ctx.cwd,
      reason: res.reason,
      detail: String(res.detail ?? "").slice(0, 200),
      stopped,
      ...extra,
    })
  );
}

function stop(ctx, ls, res, stopped, pending = []) {
  if (ls.done) return;
  ls.done = true;
  finish(ctx, ls, { outcome: "loop", loop_reason: res.reason, loop_detail: res.detail });
  safe(() => ctx.d.spawners[ls.provider].killRun(ls.runId));
  recordPending(ctx, pending);
  alert(ctx, ls, res, stopped);
  endChain(ctx);
}

async function onLoop(ctx, ls, res) {
  if (ctx.runKind === "conversation") return stop(ctx, ls, res, "conversation");
  if (ctx.handoffs >= ctx.cfg.max_handoffs) return stop(ctx, ls, res, "max_handoffs");
  // Prepare everything asynchronously before touching the running link.
  const pending = [];
  let next = null;
  for (let i = ls.linkIndex + 1; i < ctx.chain.length && !next; i++) {
    const prep = await prepare(ctx, ctx.chain[i]);
    if (prep.unavailable)
      pending.push({ link_index: i, link: ctx.chain[i], outcome: "unavailable" });
    else next = { i, prep };
  }
  if (ls.done) return;
  if (!next) return stop(ctx, ls, res, "exhausted", pending);
  let git = "";
  try {
    git = await ctx.d.gitStatus(ctx.cwd);
  } catch (e) {
    warn(e);
  }
  const link = ctx.chain[next.i];
  const prompt = withPitfalls(ctx, link, `${ctx.prompt}\n\n${handoffNote(ls.link, res, git)}`);
  // The run may have finished on its own while we prepared: then no handoff.
  if (ls.done || ctx.aborted) return;
  // One synchronous step: mark the handoff (so the kill callback is not a user kill), kill, spawn.
  ls.done = true;
  finish(ctx, ls, { outcome: "loop", loop_reason: res.reason, loop_detail: res.detail });
  safe(() => ctx.d.spawners[ls.provider].killRun(ls.runId));
  ctx.handoffs += 1;
  let h;
  try {
    h = spawnLink(ctx, next.i, next.prep, prompt, pending);
  } catch (e) {
    recordPending(ctx, pending);
    record(ctx, {
      root_run_id: ctx.rootRunId,
      link_index: next.i,
      link,
      outcome: "error",
      started_at: iso(ctx),
      ended_at: iso(ctx),
    });
    alert(ctx, ls, res, "spawn_error", { error: e.code || e.message });
    endChain(ctx);
    return;
  }
  const entry = mem.get(ls.runId);
  if (entry) entry.successor = h.id;
  else remember(ls.runId, { root: ctx.rootRunId, successor: h.id });
  safe(() =>
    ctx.d.broadcast("run_handoff", {
      runId: h.id, // lets scope.projectKeyForPayload resolve the project (successor is stamped in spawnLink)
      rootRunId: ctx.rootRunId,
      fromRunId: ls.runId,
      toRunId: h.id,
      link: ls.link,
      reason: res.reason,
    })
  );
}

/**
 * Start an automatic (non-manual) run on the first available link of `chain`.
 * Returns the first started link's spawner handle. Throws when no link can start
 * (ELABEL -> status 403, code "ELABEL"); a spawn error of that link propagates.
 */
async function startChain(opts, deps = {}) {
  const d = withDefaults(deps);
  const cfg = safe(() => R.getConfig(), null) || { loop: DEFAULT_THRESHOLDS, max_handoffs: 3 };
  const ctx = {
    ...opts,
    chain: Array.isArray(opts.chain) ? opts.chain : [],
    d,
    cfg,
    projectKey: safe(() => require("./repo-label").repoKey(opts.cwd), opts.cwd),
    rootRunId: null,
    handoffs: 0,
  };
  const pending = [];
  let first = null;
  let labelled = false;
  for (let i = 0; i < ctx.chain.length; i++) {
    const prep = await prepare(ctx, ctx.chain[i]);
    if (prep.unavailable) {
      first ??= prep.unavailable;
      if (prep.unavailable === "ELABEL") labelled = true;
      pending.push({ link_index: i, link: ctx.chain[i], outcome: "unavailable" });
      continue;
    }
    return spawnLink(ctx, i, prep, withPitfalls(ctx, ctx.chain[i], ctx.prompt), pending);
  }
  // Label refusal takes precedence over other unavailable reasons.
  if (labelled)
    throw Object.assign(new Error("Bu repo yalnız yerel model etiketli"), {
      status: 403,
      code: "ELABEL",
    });
  throw Object.assign(new Error(first || "zincir boş"), { status: 503, code: "ENOLINK" });
}

/**
 * Passive watcher for a manually chosen run: detects loops, records the outcome (manual=1) and
 * alerts, but NEVER kills or hands off. The envelope/status taps must be passed to spawnRun, so
 * call `const w = watchOnly(ctx); h = spawnRun({..., onEnvelope: w.onEnvelope, onStatus: w.onStatus}); w.attach(h)`.
 * ctx: { link, cwd, runKind, ownerUserId, permissionMode, sandbox? }. Never throws.
 * shortcut: events arriving before attach() are applied at attach, not lost.
 */
function watchOnly(ctx0, deps = {}) {
  const d = withDefaults(deps);
  const cfg = safe(() => R.getConfig(), null) || { loop: DEFAULT_THRESHOLDS, max_handoffs: 3 };
  const ctx = {
    ...ctx0,
    chain: [ctx0.link],
    d,
    cfg,
    projectKey: safe(() => require("./repo-label").repoKey(ctx0.cwd), ctx0.cwd),
    rootRunId: null,
  };
  const provider = providerOf(ctx0.link);
  const readOnly = ctx0.sandbox === "read-only" || ctx0.permissionMode === "plan";
  const ls = {
    link: ctx0.link,
    linkIndex: 0,
    provider,
    runId: null,
    outcomeId: null,
    startedAt: d.now(),
    detector: safe(() => createDetector(cfg.loop, { readOnly, now: d.now })),
    adapterState: {},
    toolCalls: 0,
    inTok: 0,
    outTok: 0,
    fileChanged: false,
    looping: false,
    done: false,
  };
  let deferred = null; // loop result or terminal status seen before attach()
  const apply = (ev) => {
    if (ls.done) return;
    ls.done = true;
    if (ev.loop) {
      finish(ctx, ls, {
        outcome: "loop",
        loop_reason: ev.loop.reason,
        loop_detail: ev.loop.detail,
      });
      alert(ctx, ls, ev.loop, "manual");
    } else finish(ctx, ls, { outcome: ev.status });
  };
  return {
    onEnvelope(env) {
      try {
        if (ls.done || ls.looping || !ls.detector) return;
        for (const ev of (ADAPTERS[provider] || (() => []))(env, ls.adapterState)) {
          if (ev.tool) ls.toolCalls += 1;
          if (ev.fileChanged) ls.fileChanged = true;
          ls.inTok += ev.inputTokens || 0;
          ls.outTok += ev.outputTokens || 0;
          const res = ls.detector.push(ev);
          if (res && !ls.looping) {
            // Alert once; the run is never stopped.
            ls.looping = true;
            if (ls.runId) apply({ loop: res });
            else deferred = { loop: res };
          }
        }
      } catch (e) {
        warn(e);
      }
    },
    onStatus(status) {
      try {
        if (!TERMINAL.has(status) || ls.done) return;
        if (ls.runId) apply({ status });
        else deferred ??= { status };
      } catch (e) {
        warn(e);
      }
    },
    attach(handle) {
      try {
        ls.runId = ctx.rootRunId = handle.id;
        remember(handle.id, { root: handle.id, successor: null });
        ls.outcomeId = record(ctx, {
          root_run_id: handle.id,
          run_id: handle.id,
          link_index: 0,
          link: ctx0.link,
          outcome: "running",
          manual: 1,
          started_at: iso(ctx),
        });
        if (deferred) apply(deferred);
      } catch (e) {
        warn(e);
      }
    },
  };
}

/** Cancel/timeout of a chain: no further handoff may spawn, and the current tail is killed. */
function abortChain(runId) {
  const ctx = chains.get(rootOf(runId));
  if (!ctx) return;
  ctx.aborted = true;
  const t = ctx.tail;
  if (t) safe(() => ctx.d.spawners[t.provider].killRun(t.runId));
  endChain(ctx);
}

function __reset() {
  mem.clear();
  chains.clear();
}

module.exports = {
  startChain,
  watchOnly,
  successor,
  abortChain,
  rootOf,
  toolEventsFromCodexEnvelope,
  toolEventsFromCursorEnvelope,
  linkPermissions,
  __reset,
  __chainCount: () => chains.size,
};
