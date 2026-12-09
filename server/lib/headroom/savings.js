/**
 * @file Headroom savings for the cockpit: exact per-flow-run savings (the run's /p/<tag> bucket in /stats) and one cumulative row per day; numbers only, never prompt content.
 * @author Caglar Ulkuderner
 */

const status = require("./status");
const os = require("os");
const path = require("path");

const runTag = (runId) => `akis-${runId}`;

/** GET /stats, or null when the proxy is down or the answer is not Headroom's. */
async function fetchStats({ fetchImpl = fetch, timeoutMs = 3000 } = {}) {
  try {
    const res = await fetchImpl(status.STATS_URL, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const body = await res.json();
    return body && typeof body.summary === "object" ? body : null;
  } catch {
    return null;
  }
}

/** { tokens, usd } of one project bucket, or null. */
function runSavings(stats, tag) {
  const p = stats?.persistent_savings?.projects?.[tag] ?? stats?.savings?.per_project?.[tag];
  if (!p) return null;
  return { tokens: Number(p.tokens_saved) || 0, usd: Number(p.compression_savings_usd) || 0 };
}

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

function recordDaily(db, stats, date = new Date().toISOString().slice(0, 10)) {
  const l = stats?.persistent_savings?.lifetime;
  if (!l) return;
  db.prepare(
    `INSERT INTO headroom_daily (date, requests, tokens_saved, compression_usd, cache_usd, output_usd)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(date) DO UPDATE SET requests=excluded.requests, tokens_saved=excluded.tokens_saved,
       compression_usd=excluded.compression_usd, cache_usd=excluded.cache_usd, output_usd=excluded.output_usd`
  ).run(
    date,
    num(l.requests),
    num(l.tokens_saved),
    num(l.compression_savings_usd),
    num(l.cache_savings_usd),
    num(l.output_savings_usd)
  );
}

/** Last `days` cumulative rows, oldest first. */
function dailyRows(db, days) {
  return db
    .prepare("SELECT * FROM headroom_daily ORDER BY date DESC LIMIT ?")
    .all(days + 1)
    .reverse();
}

/** Pure: cumulative rows → per-day gains. A drop (engine state reset) counts as zero, not negative. */
function dailyDeltas(rows) {
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1];
    const b = rows[i];
    const d = (k) => Math.max(0, num(b[k]) - num(a[k]));
    out.push({
      date: b.date,
      tokens: d("tokens_saved"),
      usd: +(d("compression_usd") + d("cache_usd") + d("output_usd")).toFixed(6),
      requests: d("requests"),
    });
  }
  return out;
}

/** Store a finished flow run's savings; a down proxy leaves the row unchanged. */
async function recordRun(db, runId, { fetchStats: get = fetchStats } = {}) {
  const s = runSavings(await get(), runTag(runId));
  if (!s) return null;
  db.prepare(
    "UPDATE flow_runs SET headroom_saved_usd = ?, headroom_saved_tokens = ? WHERE id = ?"
  ).run(s.usd, s.tokens, runId);
  return s;
}

/** Pure: /stats → the Savings section's numbers. */
// OpenCode tags requests with its project id (the repo's root commit); map those back to the folder.
const OC_TTL_MS = 10 * 60_000;
let ocCache = { at: 0, map: {} };
function opencodeProjects() {
  if (Date.now() - ocCache.at < OC_TTL_MS) return ocCache.map;
  const map = {};
  try {
    const dataHome = process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
    const Database = require("better-sqlite3");
    const db = new Database(path.join(dataHome, "opencode", "opencode.db"), {
      readonly: true,
      fileMustExist: true,
    });
    try {
      for (const r of db.prepare("SELECT id, worktree FROM project").all()) map[r.id] = r.worktree;
    } finally {
      db.close();
    }
  } catch {
    // No OpenCode, or a schema we do not know: fall back to the short id.
  }
  ocCache = { at: Date.now(), map };
  return map;
}

/** Readable name for a Headroom project key: OpenCode id -> folder, "<name>-<16 hex>" -> name, bare hex -> 8 chars. */
function projectLabel(name, oc = {}) {
  if (oc[name]) return path.basename(oc[name]);
  const m = name.match(/^(.+)-[0-9a-f]{16}$/);
  if (m) return m[1];
  if (/^[0-9a-f]{12,}$/.test(name)) return name.slice(0, 8);
  return name;
}

function summarize(stats, oc = opencodeProjects()) {
  const c = stats.summary?.cost || {};
  const b = c.breakdown || {};
  const l = stats.persistent_savings?.lifetime || {};
  const projects = stats.persistent_savings?.projects || stats.savings?.per_project || {};
  return {
    totals: {
      usd: num(c.total_saved_usd),
      measuredUsd: num(c.measured_saved_usd),
      projectedUsd: num(c.projected_saved_usd),
      pct: num(c.savings_pct),
      tokens: num(stats.summary?.compression?.total_tokens_saved_all_layers),
    },
    lifetime: {
      usd: num(l.compression_savings_usd),
      tokens: num(l.tokens_saved),
      requests: num(l.requests),
    },
    breakdown: {
      cache: num(b.cache_savings_usd),
      compression: num(b.compression_savings_usd),
      toolSearch: num(b.tool_search_savings_usd),
    },
    byAgent: (stats.agent_usage?.agents || []).map((a) => ({
      agent: String(a.agent),
      label: String(a.label ?? a.agent),
      requests: num(a.requests),
      tokens: num(a.tokens_saved),
      pct: num(a.savings_percent),
    })),
    byProject: Object.entries(projects)
      .map(([name, p]) => ({
        name,
        label: projectLabel(name, oc),
        requests: num(p.requests),
        tokens: num(p.tokens_saved),
        usd: num(p.compression_savings_usd),
      }))
      .sort((a, b2) => b2.usd - a.usd),
  };
}

/** Pure: last requests, whitelisted numeric fields only (no prompt text, no tags/paths). */
function activity(stats, limit = 50) {
  const list = Array.isArray(stats.recent_requests) ? stats.recent_requests : [];
  return list
    .slice(-limit)
    .reverse()
    .map((r) => ({
      at: String(r.timestamp ?? ""),
      provider: String(r.provider ?? ""),
      model: String(r.model ?? ""),
      before: num(r.input_tokens_original),
      after: num(r.input_tokens_optimized),
      saved: num(r.tokens_saved),
      pct: num(r.savings_percent),
      cacheHit: r.cache_hit === true,
      transforms: Array.isArray(r.transforms_applied) ? r.transforms_applied.map(String) : [],
    }));
}

let timer = null;
/** Hourly daily-row upsert while the cockpit runs. */
function startPoller(db, intervalMs = 3_600_000) {
  if (timer) return;
  const tick = () =>
    fetchStats()
      .then((s) => s && recordDaily(db, s))
      .catch(() => {});
  tick();
  timer = setInterval(tick, intervalMs);
  timer.unref();
}

module.exports = {
  runTag,
  fetchStats,
  runSavings,
  recordDaily,
  dailyRows,
  dailyDeltas,
  recordRun,
  startPoller,
  summarize,
  projectLabel,
  activity,
};
