/**
 * @file Rules-based alerting engine. Evaluates user-defined alert rules against
 * live activity: event-driven rules (event_pattern, token_threshold) run on
 * every hook ingest, time-based rules (inactivity, status_duration) run on a
 * periodic sweep. Fired alerts are persisted to alert_events with per-scope
 * cooldown dedup and broadcast to clients as `alert_triggered`.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

const { db, stmts } = require("../db");
const { broadcast } = require("../websocket");
const loopDetector = require("./loop-detector");

const RULE_TYPES = ["event_pattern", "inactivity", "status_duration", "token_threshold", "loop"];
const LOOP_CRITERIA = ["repeat", "error", "idle"];
const AGENT_STATUSES = ["working", "waiting"];

// Enabled-rules cache. Hook ingest is hot — re-querying alert_rules on every
// event would be wasted work since rules only change through the CRUD routes,
// which call invalidateRuleCache().
let rulesCache = null;

function invalidateRuleCache() {
  rulesCache = null;
}

function loadEnabledRules() {
  if (rulesCache) return rulesCache;
  rulesCache = stmts.listEnabledAlertRules.all().map((row) => {
    let config = {};
    try {
      config = JSON.parse(row.config || "{}");
    } catch {
      /* tolerate hand-edited bad JSON — rule simply never matches */
    }
    return { ...row, config };
  });
  return rulesCache;
}

/**
 * Validate and normalize a rule config for its type. Returns
 * `{ ok: true, config }` with defaults applied, or `{ ok: false, error }`.
 */
function validateRuleConfig(ruleType, config) {
  if (!RULE_TYPES.includes(ruleType)) {
    return { ok: false, error: `rule_type must be one of: ${RULE_TYPES.join(", ")}` };
  }
  const cfg = config && typeof config === "object" && !Array.isArray(config) ? config : null;
  if (!cfg) return { ok: false, error: "config must be an object" };

  const num = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);

  switch (ruleType) {
    case "event_pattern": {
      const out = {};
      for (const key of ["event_type", "tool_name", "summary_contains"]) {
        if (cfg[key] != null) {
          if (typeof cfg[key] !== "string" || !cfg[key].trim()) {
            return { ok: false, error: `${key} must be a non-empty string` };
          }
          out[key] = cfg[key].trim();
        }
      }
      if (!out.event_type && !out.tool_name && !out.summary_contains) {
        return {
          ok: false,
          error: "event_pattern needs at least one of event_type, tool_name, summary_contains",
        };
      }
      const count = cfg.count == null ? 1 : num(cfg.count);
      if (!count || !Number.isInteger(count)) {
        return { ok: false, error: "count must be a positive integer" };
      }
      out.count = count;
      if (count > 1) {
        const window = cfg.window_minutes == null ? 5 : num(cfg.window_minutes);
        if (!window) return { ok: false, error: "window_minutes must be a positive number" };
        out.window_minutes = window;
      }
      return { ok: true, config: out };
    }
    case "inactivity": {
      const minutes = num(cfg.minutes);
      if (!minutes) return { ok: false, error: "minutes must be a positive number" };
      return { ok: true, config: { minutes } };
    }
    case "status_duration": {
      if (!AGENT_STATUSES.includes(cfg.status)) {
        return { ok: false, error: `status must be one of: ${AGENT_STATUSES.join(", ")}` };
      }
      const minutes = num(cfg.minutes);
      if (!minutes) return { ok: false, error: "minutes must be a positive number" };
      return { ok: true, config: { status: cfg.status, minutes } };
    }
    case "token_threshold": {
      const total = num(cfg.total_tokens);
      if (!total || !Number.isInteger(total)) {
        return { ok: false, error: "total_tokens must be a positive integer" };
      }
      return { ok: true, config: { total_tokens: total } };
    }
    case "loop": {
      const criteria = cfg.criteria === undefined ? LOOP_CRITERIA : cfg.criteria;
      if (
        !Array.isArray(criteria) ||
        !criteria.length ||
        criteria.some((c) => !LOOP_CRITERIA.includes(c))
      ) {
        return {
          ok: false,
          error: `criteria must be a non-empty subset of: ${LOOP_CRITERIA.join(", ")}`,
        };
      }
      return { ok: true, config: { criteria: [...new Set(criteria)] } };
    }
    default:
      return { ok: false, error: "unsupported rule_type" };
  }
}

/**
 * Fire an alert unless the same rule already fired for the same scope inside
 * its cooldown window. Persists the alert row and broadcasts it. Returns the
 * inserted row, or null when suppressed by cooldown.
 */
function fireAlert(rule, { sessionId = null, agentId = null, message, details = null }) {
  const last = stmts.lastAlertFor.get(rule.id, sessionId, agentId);
  if (last) {
    const elapsedMs = Date.now() - new Date(last.triggered_at).getTime();
    if (elapsedMs < rule.cooldown_seconds * 1000) return null;
  }

  const info = stmts.insertAlertEvent.run(
    rule.id,
    rule.name,
    rule.rule_type,
    sessionId,
    agentId,
    message,
    details ? JSON.stringify(details) : null
  );
  const alert = stmts.getAlertEvent.get(info.lastInsertRowid);
  broadcast("alert_triggered", alert);

  // Fan out to configured webhook targets. Detached and fail-safe — webhook
  // delivery must never slow or break alert firing. Lazy-required to keep the
  // module graph acyclic and tolerate any load-order edge case.
  try {
    const { dispatchAlert } = require("./webhooks");
    Promise.resolve(dispatchAlert(alert)).catch(() => {});
  } catch (err) {
    console.warn("[ALERTS] webhook dispatch failed:", err?.message || err);
  }

  return alert;
}

// Dynamic count-in-window queries vary by which pattern fields a rule sets;
// cache prepared statements by their SQL so hot rules don't re-prepare.
const countStmtCache = new Map();

function countMatchingEvents(sessionId, cfg) {
  const where = ["session_id = ?", "created_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?)"];
  const params = [sessionId, `-${cfg.window_minutes * 60} seconds`];
  if (cfg.event_type) {
    where.push("event_type = ?");
    params.push(cfg.event_type);
  }
  if (cfg.tool_name) {
    where.push("tool_name = ?");
    params.push(cfg.tool_name);
  }
  if (cfg.summary_contains) {
    where.push("LOWER(COALESCE(summary, '')) LIKE ?");
    params.push(`%${cfg.summary_contains.toLowerCase()}%`);
  }
  const sql = `SELECT COUNT(*) as count FROM events WHERE ${where.join(" AND ")}`;
  let stmt = countStmtCache.get(sql);
  if (!stmt) {
    stmt = db.prepare(sql);
    countStmtCache.set(sql, stmt);
  }
  return stmt.get(...params).count;
}

function matchesPattern(event, cfg) {
  if (cfg.event_type && event.event_type !== cfg.event_type) return false;
  if (cfg.tool_name && event.tool_name !== cfg.tool_name) return false;
  if (
    cfg.summary_contains &&
    !(event.summary || "").toLowerCase().includes(cfg.summary_contains.toLowerCase())
  ) {
    return false;
  }
  return true;
}

// Token totals only move on hooks that read the transcript — skip the SUM
// query for the rest of the event stream.
const TOKEN_BEARING_EVENTS = new Set(["PostToolUse", "Stop", "SubagentStop", "SessionEnd"]);

// Sweep queries are static — prepare once at module load instead of on every
// 60s tick. The time window arrives as a strftime modifier parameter.
const staleSessionsStmt = db.prepare(
  `SELECT id, name FROM sessions
   WHERE status = 'active'
     AND updated_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?)`
);
const stuckAgentsStmt = db.prepare(
  `SELECT a.id, a.session_id, a.name FROM agents a
   JOIN sessions s ON s.id = a.session_id
   WHERE s.status = 'active' AND a.status = ?
     AND a.updated_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?)`
);

// Per-session terminal loop detectors (only while an enabled `loop` rule exists).
// Insertion-ordered Map: oldest session is evicted past LOOP_MAX_SESSIONS.
const LOOP_MAX_SESSIONS = 500;
const FILE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const loopDetectors = new Map();

// routing.localStatus() is async (probes Ollama), so ingest never awaits it:
// the last result is cached (60s) and refreshed in the background. The first
// alert after startup may therefore carry run_link null; that is acceptable.
let localCache = { at: 0, available: false };
let localRefreshing = null;
function refreshLocalStatus() {
  if (!localRefreshing) {
    localRefreshing = Promise.resolve()
      .then(() => require("./routing").localStatus())
      .then((s) => {
        localCache = { at: Date.now(), available: !!s?.available };
      })
      .catch(() => {
        localCache = { at: Date.now(), available: false };
      })
      .finally(() => {
        localRefreshing = null;
      });
  }
  return localRefreshing;
}

function loopToolEvent(event, data) {
  const d = data && typeof data === "object" ? data : {};
  const tool = typeof event.tool_name === "string" ? event.tool_name : null;
  const tokens = Number(d.tokens);
  const tk = Number.isFinite(tokens) ? { tokens } : {};
  if (event.event_type === "PreToolUse" && tool) {
    return { tool, inputKey: loopDetector.inputKey(d.tool_input), ...tk };
  }
  if (event.event_type === "PostToolUseFailure") {
    const e = d.error ?? d.tool_response?.error;
    return { error: String(typeof e === "string" && e ? e : "tool error").slice(0, 200), ...tk };
  }
  if (event.event_type === "PostToolUse") {
    const r = d.tool_response;
    const obj = r && typeof r === "object" ? r : {};
    if (obj.is_error === true || obj.error || d.error) {
      return { error: String(obj.error || d.error || "tool error").slice(0, 200), ...tk };
    }
    if (FILE_TOOLS.has(tool)) return { fileChanged: true, ...tk };
    return tk.tokens !== undefined ? tk : null;
  }
  return null;
}

function evaluateLoop(event, data, rules) {
  const loopRules = rules.filter((r) => r.rule_type === "loop");
  if (!loopRules.length) {
    loopDetectors.clear();
    return;
  }
  const ev = loopToolEvent(event, data);
  if (!ev) return;
  // Cockpit runs are watched by the routing supervisor (fireLoop); skip them here to avoid duplicate alerts.
  try {
    if (
      db.prepare("SELECT 1 FROM dashboard_runs WHERE session_id = ? LIMIT 1").get(event.session_id)
    )
      return;
  } catch {
    /* lookup failed: keep the terminal detector */
  }
  // Keyed per agent too, so parallel subagents do not share one repeat window.
  const key = `${event.session_id}:${event.agent_id || ""}`;
  let det = loopDetectors.get(key);
  if (!det) {
    const routing = require("./routing");
    det = loopDetector.createDetector(routing.getConfig().loop);
    loopDetectors.set(key, det);
    if (loopDetectors.size > LOOP_MAX_SESSIONS)
      loopDetectors.delete(loopDetectors.keys().next().value);
  }
  const hit = det.push(ev);
  if (!hit) return;
  if (Date.now() - localCache.at > 60_000) refreshLocalStatus();
  const cwd = (data && typeof data.cwd === "string" && data.cwd) || null;
  const run_link =
    cwd && localCache.available ? `/run?cwd=${encodeURIComponent(cwd)}&model=auto` : null;
  for (const rule of loopRules) {
    if (!(rule.config.criteria || LOOP_CRITERIA).includes(hit.reason)) continue;
    fireAlert(rule, {
      sessionId: event.session_id,
      agentId: event.agent_id || null,
      message: `${rule.name}: loop (${hit.reason}) ${hit.detail || ""}`.trim(),
      details: { reason: hit.reason, detail: hit.detail, cwd, run_link },
    });
  }
}

/**
 * Evaluate event-driven rules against one freshly ingested event. Must never
 * throw — hook ingestion stays fail-safe regardless of rule misconfiguration.
 */
function evaluateEvent(event, data) {
  if (!event || !event.session_id) return;
  let rules;
  try {
    rules = loadEnabledRules();
  } catch (err) {
    console.warn("[ALERTS] rule load failed:", err?.message || err);
    return;
  }

  try {
    evaluateLoop(event, data, rules);
  } catch (err) {
    console.warn("[ALERTS] loop detection failed:", err?.message || err);
  }

  for (const rule of rules) {
    try {
      if (rule.rule_type === "event_pattern") {
        const cfg = rule.config;
        if (!matchesPattern(event, cfg)) continue;
        if (cfg.count > 1) {
          const seen = countMatchingEvents(event.session_id, cfg);
          if (seen < cfg.count) continue;
          fireAlert(rule, {
            sessionId: event.session_id,
            agentId: event.agent_id || null,
            message: `${rule.name}: ${seen} matching events in ${cfg.window_minutes} min (threshold ${cfg.count})`,
            details: { matched: cfg, observed_count: seen, last_event_type: event.event_type },
          });
        } else {
          fireAlert(rule, {
            sessionId: event.session_id,
            agentId: event.agent_id || null,
            message: `${rule.name}: event matched (${event.event_type}${event.tool_name ? ` · ${event.tool_name}` : ""})`,
            details: { matched: cfg, summary: event.summary || null },
          });
        }
      } else if (rule.rule_type === "token_threshold") {
        if (!TOKEN_BEARING_EVENTS.has(event.event_type)) continue;
        const totals = stmts.sessionTokenTotals.get(event.session_id);
        const total =
          totals.input_tokens +
          totals.output_tokens +
          totals.cache_read_tokens +
          totals.cache_write_tokens;
        if (total < rule.config.total_tokens) continue;
        fireAlert(rule, {
          sessionId: event.session_id,
          message: `${rule.name}: session used ${total.toLocaleString()} tokens (threshold ${rule.config.total_tokens.toLocaleString()})`,
          details: { total_tokens: total, threshold: rule.config.total_tokens },
        });
      }
    } catch (err) {
      console.warn(`[ALERTS] rule "${rule.name}" evaluation failed:`, err?.message || err);
    }
  }
}

/**
 * Evaluate time-based rules (inactivity, status_duration). Called by the
 * periodic sweep; exported so tests can invoke it deterministically.
 */
function sweepTimeRules() {
  let rules;
  try {
    rules = loadEnabledRules();
  } catch (err) {
    console.warn("[ALERTS] rule load failed:", err?.message || err);
    return;
  }

  for (const rule of rules) {
    try {
      if (rule.rule_type === "inactivity") {
        // sessions.updated_at is bumped on every ingested event (touchSession),
        // so "stale updated_at on an active session" ≡ "no events for N min".
        const stale = staleSessionsStmt.all(`-${rule.config.minutes * 60} seconds`);
        for (const session of stale) {
          fireAlert(rule, {
            sessionId: session.id,
            message: `${rule.name}: no activity on "${session.name || session.id}" for ${rule.config.minutes} min`,
            details: { minutes: rule.config.minutes },
          });
        }
      } else if (rule.rule_type === "status_duration") {
        // agents.updated_at moves on any agent update (status flips, tool
        // changes), so this detects agents *stuck* in a status with no
        // activity — the hung-agent case the rule exists for.
        const stuck = stuckAgentsStmt.all(
          rule.config.status,
          `-${rule.config.minutes * 60} seconds`
        );
        for (const agent of stuck) {
          fireAlert(rule, {
            sessionId: agent.session_id,
            agentId: agent.id,
            message: `${rule.name}: agent "${agent.name}" stuck in ${rule.config.status} for ${rule.config.minutes} min`,
            details: { status: rule.config.status, minutes: rule.config.minutes },
          });
        }
      }
    } catch (err) {
      console.warn(`[ALERTS] rule "${rule.name}" sweep failed:`, err?.message || err);
    }
  }
}

// Periodic sweep for the time-based rules. unref'd so it never keeps the
// process (or the test runner) alive — same pattern as the hooks watchdog.
const SWEEP_INTERVAL_MS = 60_000;
const sweepTimer = setInterval(sweepTimeRules, SWEEP_INTERVAL_MS);
if (sweepTimer.unref) sweepTimer.unref();

/**
 * Fire a routing loop alert through every enabled `loop` rule (rule type validated
 * separately). No matching rule means nothing fires. Never throws.
 */
function fireLoop(details) {
  try {
    const message = `Loop (${details?.reason || "?"}) on ${details?.link || "?"}`;
    // The run's session lets scoped users (incl. its owner) see the alert; null while unknown.
    let sessionId = null;
    try {
      if (details?.runId)
        sessionId =
          db.prepare("SELECT session_id FROM dashboard_runs WHERE id = ?").get(details.runId)
            ?.session_id || null;
    } catch {
      /* best effort */
    }
    return loadEnabledRules()
      .filter((r) => r.rule_type === "loop")
      .map((rule) =>
        // Cooldown is keyed per cockpit run (root run id), not shared by all runs.
        fireAlert(rule, {
          sessionId,
          agentId: details?.rootRunId != null ? String(details.rootRunId) : null,
          message,
          details,
        })
      )
      .filter(Boolean);
  } catch (err) {
    console.warn("[ALERTS] loop alert failed:", err?.message || err);
    return [];
  }
}

module.exports = {
  RULE_TYPES,
  _resetLoopDetectors: () => loopDetectors.clear(),
  _loopDetectorCount: () => loopDetectors.size,
  _refreshLocalStatus: refreshLocalStatus,
  fireLoop,
  validateRuleConfig,
  evaluateEvent,
  sweepTimeRules,
  fireAlert,
  invalidateRuleCache,
};
