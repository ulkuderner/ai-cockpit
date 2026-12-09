/**
 * @file Headroom savings for the cockpit: exact per-flow-run savings (the run's /p/<tag> bucket in /stats) and one cumulative row per day; numbers only, never prompt content.
 * @author Caglar Ulkuderner
 */

const status = require("./status");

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
};
