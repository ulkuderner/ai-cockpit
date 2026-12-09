/**
 * @file agent-lanes.js
 * @description Builds per-agent time lanes for a session (error/warn markers, parallelism
 * step function, idle gaps) and aggregates tool latency from PreToolUse/PostToolUse pairs.
 * Pure functions over plain rows; the routes do the SQL.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

const ERROR_RE = /error|failure|failed/i;
const WARN_TYPES = new Set(["Interrupted", "Compaction", "Notification"]);
const WARN_RE = /abort|interrupt|warn/i;
const SAMPLE_KEEP = 40;

/** Classify an event row as "error", "warn" or null. */
function classifyEvent(e) {
  const type = e.event_type || "";
  if (ERROR_RE.test(type) || e.is_error === 1 || e.is_error === true) return "error";
  if (WARN_TYPES.has(type) || WARN_RE.test(type)) return "warn";
  return null;
}

const ts = (s) => (s ? Date.parse(s) : NaN);

/**
 * Build lanes for a session.
 *
 * @param {object[]} agents - Agent rows (id, name, type, subagent_type, status, started_at, ended_at, parent_agent_id).
 * @param {object[]} events - Event rows (id, agent_id, event_type, tool_name, summary, created_at, is_error).
 * @param {{now?: number, idleMs?: number}} [opts]
 */
function buildLanes(agents, events, opts = {}) {
  const now = opts.now ?? Date.now();
  const idleMs = opts.idleMs ?? 60000;
  const mainId = (agents.find((a) => a.type === "main") || agents[0] || {}).id;
  const byId = new Map(agents.map((a) => [a.id, a]));

  const perAgent = new Map(agents.map((a) => [a.id, { count: 0, last: NaN, markers: [] }]));
  const sorted = [...events].sort((a, b) => ts(a.created_at) - ts(b.created_at) || a.id - b.id);
  for (const e of sorted) {
    const slot = perAgent.get(byId.has(e.agent_id) ? e.agent_id : mainId);
    if (!slot) continue;
    const t = ts(e.created_at);
    slot.count++;
    slot.last = t;
    const kind = classifyEvent(e);
    if (kind)
      slot.markers.push({ t, kind, type: e.event_type, summary: e.summary ?? null, id: e.id });
  }

  const depthOf = (a, seen = new Set()) => {
    const p = a.parent_agent_id && byId.get(a.parent_agent_id);
    if (!p || seen.has(a.id)) return 0;
    seen.add(a.id);
    return 1 + depthOf(p, seen);
  };

  const lanes = agents.map((a) => {
    const slot = perAgent.get(a.id);
    const start = ts(a.started_at);
    const ended = ts(a.ended_at);
    const live = a.status === "working" || a.status === "waiting";
    let end = ended;
    if (Number.isNaN(end)) end = live ? now : Number.isNaN(slot.last) ? start : slot.last;
    return {
      id: a.id,
      name: a.name,
      type: a.type,
      subagentType: a.subagent_type ?? null,
      parentId: a.parent_agent_id ?? null,
      status: a.status,
      depth: depthOf(a),
      start,
      end: Math.max(start, end),
      open: Number.isNaN(ended) && live,
      events: slot.count,
      markers: slot.markers,
    };
  });

  // Tree order: parents before children, siblings by start.
  const kids = new Map();
  for (const l of lanes) {
    const p = l.parentId && byId.has(l.parentId) ? l.parentId : null;
    if (!kids.has(p)) kids.set(p, []);
    kids.get(p).push(l);
  }
  const ordered = [];
  const seen = new Set();
  const walk = (p) => {
    for (const l of (kids.get(p) || []).sort((a, b) => a.start - b.start)) {
      if (seen.has(l.id)) continue;
      seen.add(l.id);
      ordered.push(l);
      walk(l.id);
    }
  };
  walk(null);
  for (const l of lanes) if (!seen.has(l.id)) ordered.push(l); // cyclic parents

  // Parallelism: sweep over lane intervals.
  const edges = [];
  for (const l of lanes) {
    edges.push([l.start, 1], [l.end, -1]);
  }
  edges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const parallelism = [];
  let n = 0;
  let maxParallel = 0;
  for (const [t, d] of edges) {
    n += d;
    maxParallel = Math.max(maxParallel, n);
    const prev = parallelism[parallelism.length - 1];
    if (prev && prev.t === t) prev.n = n;
    else parallelism.push({ t, n });
  }

  const idleGaps = [];
  for (let i = 1; i < sorted.length; i++) {
    const a = ts(sorted[i - 1].created_at);
    const b = ts(sorted[i].created_at);
    if (b - a >= idleMs) idleGaps.push({ start: a, end: b, ms: b - a });
  }

  const starts = lanes.map((l) => l.start);
  const ends = lanes.map((l) => l.end);
  return {
    start: starts.length ? Math.min(...starts) : null,
    end: ends.length ? Math.max(...ends) : null,
    lanes: ordered,
    parallelism,
    maxParallel,
    idleGaps,
  };
}

/**
 * Tool latency from PreToolUse -> PostToolUse pairs. Pairs by tool_use_id; rows without one pair
 * FIFO per agent and tool. Returns per tool {tool, count, last, min, max, p95, samples}, busiest first.
 */
function toolLatency(events) {
  // Pre and Post can share a millisecond: the row id keeps write order.
  const sorted = [...events].sort(
    (a, b) => ts(a.created_at) - ts(b.created_at) || (a.id ?? 0) - (b.id ?? 0)
  );
  const byUse = new Map();
  const fifo = new Map();
  const out = new Map();
  for (const e of sorted) {
    const t = ts(e.created_at);
    if (/^pretooluse$/i.test(e.event_type)) {
      if (e.tool_use_id) byUse.set(e.tool_use_id, t);
      else {
        const k = `${e.agent_id}\u0000${e.tool_name}`;
        if (!fifo.has(k)) fifo.set(k, []);
        fifo.get(k).push(t);
      }
      continue;
    }
    if (!/^posttooluse/i.test(e.event_type)) continue;
    let t0;
    if (e.tool_use_id) {
      t0 = byUse.get(e.tool_use_id);
      byUse.delete(e.tool_use_id);
    } else {
      t0 = fifo.get(`${e.agent_id}\u0000${e.tool_name}`)?.shift();
    }
    if (t0 === undefined || Number.isNaN(t) || t < t0) continue;
    const tool = e.tool_name || "?";
    if (!out.has(tool)) out.set(tool, []);
    out.get(tool).push(t - t0);
  }
  return [...out.entries()]
    .map(([tool, all]) => {
      const s = [...all].sort((a, b) => a - b);
      return {
        tool,
        count: all.length,
        last: all[all.length - 1],
        min: s[0],
        max: s[s.length - 1],
        p95: s[Math.max(0, Math.ceil(0.95 * s.length) - 1)],
        samples: all.slice(-SAMPLE_KEEP),
      };
    })
    .sort((a, b) => b.count - a.count || a.tool.localeCompare(b.tool));
}

module.exports = { classifyEvent, buildLanes, toolLatency };
