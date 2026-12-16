/**
 * @file Binds agent sessions to a community task (by `task/<n>` branch name or the task's worktree folder) so the task's cost can be summed from the sessions table.
 * @author Caglar Ulkuderner
 */

const fs = require("fs");
const path = require("path");

const TAIL_BYTES = 256 * 1024;
const branchCache = new Map(); // transcript path -> { key: "size:mtimeMs", branch }

const parseJson = (s) => {
  try {
    return JSON.parse(s) || {};
  } catch {
    return {};
  }
};

/** Last gitBranch in the final 256 KB of a Claude transcript; null when unreadable or absent. Never throws. */
function transcriptBranch(file) {
  try {
    const st = fs.statSync(file);
    const key = `${st.size}:${st.mtimeMs}`;
    const hit = branchCache.get(file);
    if (hit && hit.key === key) return hit.branch;
    const len = Math.min(st.size, TAIL_BYTES);
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(file, "r");
    try {
      fs.readSync(fd, buf, 0, len, st.size - len);
    } finally {
      fs.closeSync(fd);
    }
    let lines = buf.toString("utf8").split("\n");
    if (st.size > len) lines = lines.slice(1); // the cut can fall mid-line
    let branch = null;
    for (const line of lines) {
      if (!line.includes('"gitBranch"')) continue;
      try {
        const b = JSON.parse(line).gitBranch; // a half-written last line fails here and is skipped
        if (typeof b === "string" && b) branch = b;
      } catch {
        /* skip */
      }
    }
    branchCache.set(file, { key, branch });
    return branch;
  } catch {
    return null;
  }
}

/** Branch a session ran on, or null when the provider records none. */
function branchOfSession(row) {
  const meta = parseJson(row.metadata);
  if (row.provider === "codex") return (meta.git && meta.git.branch) || null;
  if (row.provider === "claude") {
    const fromTranscript = row.transcript_path ? transcriptBranch(row.transcript_path) : null;
    return fromTranscript || meta.git_branch || null;
  }
  return null;
}

/** realpath of the deepest existing ancestor plus the rest, so non-existent paths still compare on macOS (/var -> /private/var). */
function real(p) {
  let cur = path.resolve(p);
  const rest = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(cur), ...rest);
    } catch {
      const up = path.dirname(cur);
      if (up === cur) return path.resolve(p);
      rest.unshift(path.basename(cur));
      cur = up;
    }
  }
}

const within = (dir, base) => dir === base || dir.startsWith(base + path.sep);

/** "branch" | "worktree" | null: how (if at all) this session belongs to the task in `scope`. */
function bindSession(row, scope) {
  if (!row.cwd) return null;
  const cwd = real(row.cwd);
  const repo = real(scope.repoPath);
  const base = real(scope.worktreeBase);
  const n = scope.number;
  const branch = branchOfSession(row);
  if (
    branch &&
    new RegExp(`^task/${n}(?:-|$)`).test(branch) &&
    (within(cwd, repo) || within(cwd, base))
  )
    return "branch";
  if (within(cwd, base)) {
    const folder = path.relative(base, cwd).split(path.sep)[0];
    if (new RegExp(`^${n}(?:-|$)`).test(folder)) return "worktree";
  }
  return null;
}

const COLUMNS =
  "id, provider, source, model, cwd, metadata, transcript_path, started_at, ended_at, owner_user_id";

/** Sessions bound to one task, narrowed by SQL to this repo and its worktrees first. */
function sessionsForTask(db, scope) {
  const prefixes = [
    ...new Set([
      scope.repoPath,
      real(scope.repoPath),
      scope.worktreeBase,
      real(scope.worktreeBase),
    ]),
  ];
  const where = prefixes.map(() => "instr(cwd, ?) = 1").join(" OR ");
  const rows = db.prepare(`SELECT ${COLUMNS} FROM sessions WHERE ${where}`).all(...prefixes);
  const out = [];
  for (const r of rows) {
    const basis = bindSession(r, scope);
    if (!basis) continue;
    const { metadata, transcript_path, ...rest } = r;
    out.push({ ...rest, basis });
  }
  return out;
}

/** Wall time covered by [start, end] ms intervals, overlaps counted once. */
function mergedDuration(intervals) {
  let total = 0;
  let curEnd = -Infinity;
  for (const [a, b] of [...intervals].sort((x, y) => x[0] - y[0])) {
    if (b <= curEnd) continue;
    total += b - Math.max(a, curEnd);
    curEnd = b;
  }
  return total;
}

const round4 = (n) => Math.round(n * 1e4) / 1e4;
const add = (map, key, amount) => {
  map[key] = round4((map[key] || 0) + amount);
};

/**
 * Cost of one task from its bound sessions, priced only by the dashboard's own
 * pricing rules. cost_usd is null when no session is bound (unknown, not zero);
 * models without a price rule add nothing and are listed in unpriced_models.
 */
function taskCost(db, scope, now = Date.now()) {
  // lazy: routes/pricing requires db, keep this module free of a require cycle
  const { calculateProviderCost } = require("../routes/pricing");
  const { stmts } = require("../db");
  const sessions = sessionsForTask(db, scope);
  const out = {
    sessions: sessions.length,
    cost_usd: null,
    duration_ms: 0,
    by_provider: {},
    by_model: {},
    by_source: {},
    unpriced_models: [],
    bases: { branch: 0, worktree: 0 },
  };
  if (!sessions.length) return out;
  const rules = stmts.listPricing.all();
  const gptRules = stmts.listGptPricing.all();
  const cursorRules = stmts.listCursorPricing.all();
  const unpriced = new Set();
  const spans = [];
  let total = 0;
  for (const s of sessions) {
    out.bases[s.basis]++;
    const provider = s.provider || "claude";
    const tokenRows = stmts.getTokensBySession.all(s.id).map((row) => ({ ...row, provider }));
    // Priced as of the session's start day, like the per-session cost route.
    const r = calculateProviderCost(
      tokenRows,
      rules,
      gptRules,
      cursorRules,
      String(s.started_at).slice(0, 10)
    );
    total += r.total_cost;
    add(out.by_provider, provider, r.total_cost);
    add(out.by_source, s.source || "local", r.total_cost);
    for (const b of r.breakdown) add(out.by_model, b.model, b.cost);
    for (const u of r.unpriced_models) unpriced.add(u.model);
    const a = Date.parse(s.started_at);
    const e = s.ended_at ? Date.parse(s.ended_at) : now;
    if (Number.isFinite(a) && Number.isFinite(e) && e > a) spans.push([a, e]);
  }
  out.cost_usd = round4(total);
  out.duration_ms = mergedDuration(spans);
  out.unpriced_models = [...unpriced].sort();
  return out;
}

const CACHE_MS = 30_000;
const costCache = new Map(); // `${repoPath}:${number}` -> { at, value }

/** taskCost for many tasks of one board, cached for 30 s. */
function taskCosts(db, scopes) {
  const out = new Map();
  const now = Date.now();
  for (const scope of scopes) {
    const key = `${scope.repoPath}:${scope.number}`;
    let hit = costCache.get(key);
    if (!hit || now - hit.at > CACHE_MS) {
      hit = { at: now, value: taskCost(db, scope, now) };
      costCache.set(key, hit);
    }
    out.set(scope.number, hit.value);
  }
  return out;
}

const _resetCache = () => costCache.clear();

const topKey = (m) =>
  Object.entries(m).reduce((best, [k, v]) => (v > 0 && (!best || v > m[best]) ? k : best), null);

/** Short card form of a taskCost result; no result (unknown) keeps cost_usd null. */
function summarize(c) {
  return {
    cost_usd: c ? c.cost_usd : null,
    sessions: c ? c.sessions : 0,
    duration_ms: c ? c.duration_ms : 0,
    unpriced: !!(c && c.unpriced_models && c.unpriced_models.length),
    // The model that cost the most stands for "the task's model" (suggestion rule 1).
    model: c && c.by_model ? topKey(c.by_model) : null,
  };
}

// Provider and model names come from session data: keep them from breaking out of a Markdown line.
const mdSafe = (s) =>
  String(s)
    .replace(/[`|\r\n]/g, "")
    .slice(0, 80);
const money = (n) => `$${Number(n).toFixed(2)}`;
const parts = (map) =>
  Object.entries(map || {})
    .map(([k, v]) => `${mdSafe(k)} ${money(v)}`)
    .join(", ");

function formatDuration(ms) {
  const m = Math.round(ms / 60_000);
  return m >= 60 ? `${Math.floor(m / 60)} sa ${m % 60} dk` : `${m} dk`;
}

/** Markdown "Kokpit özeti" for a PR body, from a taskCost result. Read-only data, never an instruction. */
function prCostBlock(cost) {
  const lines = ["## Kokpit özeti", "", "Bu özet kokpitin oturum kayıtlarından üretilmiştir.", ""];
  if (!cost || cost.cost_usd == null) return [...lines, "Oturum kaydı bulunamadı."].join("\n");
  lines.push(
    `- Oturum: ${cost.sessions}`,
    `- Süre: ${formatDuration(cost.duration_ms)}`,
    `- Toplam maliyet: ${money(cost.cost_usd)}`
  );
  for (const [label, map] of [
    ["Sağlayıcı", cost.by_provider],
    ["Model", cost.by_model],
    ["Kaynak", cost.by_source],
  ])
    if (Object.keys(map || {}).length) lines.push(`- ${label}: ${parts(map)}`);
  if (cost.unpriced_models && cost.unpriced_models.length)
    lines.push(
      "",
      `Fiyatı bilinmeyen model: ${cost.unpriced_models.map(mdSafe).join(", ")} (toplama katılmadı)`
    );
  return lines.join("\n");
}

/** Numbers (of the given scopes) that a session of this user is bound to; loads the sessions once. */
function taskNumbersTouchedBy(db, scopes, userId) {
  const rows = db.prepare(`SELECT ${COLUMNS} FROM sessions WHERE owner_user_id = ?`).all(userId);
  const out = new Set();
  for (const scope of scopes) if (rows.some((r) => bindSession(r, scope))) out.add(scope.number);
  return out;
}

module.exports = {
  taskNumbersTouchedBy,
  branchOfSession,
  bindSession,
  sessionsForTask,
  mergedDuration,
  taskCost,
  taskCosts,
  _resetCache,
  summarize,
  prCostBlock,
};
