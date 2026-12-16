/**
 * @file AI Cockpit memory map: the instruction and memory files agents load (~/.claude/CLAUDE.md,
 * CLAUDE.md / CLAUDE.local.md / AGENTS.md in session cwds, ~/.claude/projects/<p>/memory/*.md) with
 * their size and how often the Read tool read them. Read only: files are stat'ed and at most the first
 * few KB are read for frontmatter `name` / `description`; bodies never leave this module. Nothing
 * outside the home dir is listed, symlinks pointing out of it included.
 * @author Caglar Ulkuderner
 */

const fs = require("fs");
const { scopeFor, scopeSql, sessionIdScopeSql, cwdAllowed } = require("./scope");
const os = require("os");
const path = require("path");

const CHARS_PER_TOKEN = 4;
const MAX_FILES = 400;
const MAX_CWDS = 300;
const HEAD_BYTES = 4096;
const PROJECT_FILES = ["CLAUDE.md", "CLAUDE.local.md", "AGENTS.md"];

const realOrNull = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
};

/** Frontmatter `name` / `description` from the first HEAD_BYTES of a file; never more. */
function frontmatter(file) {
  let head = "";
  try {
    const fd = fs.openSync(file, "r");
    try {
      const buf = Buffer.alloc(HEAD_BYTES);
      head = buf.toString("utf8", 0, fs.readSync(fd, buf, 0, HEAD_BYTES, 0));
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return {};
  }
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(head);
  if (!m) return {};
  const out = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^(name|description):\s*(.*)$/.exec(line);
    if (kv) out[kv[1]] = kv[2].replace(/^["']|["']$/g, "").slice(0, 200);
  }
  return out;
}

/** Read counts and last read time per file path from PreToolUse Read events, grouped in SQL. */
function readStats(db, days, scope) {
  const rows = db
    .prepare(
      `SELECT file, COUNT(*) AS reads, MAX(created_at) AS last FROM (
         SELECT json_extract(data, '$.tool_input.file_path') AS file, created_at FROM events
         WHERE event_type = 'PreToolUse' AND tool_name = 'Read' AND data LIKE '%.md%'
           AND json_valid(data)
           AND created_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?)
           AND ${scope.sql}
       ) WHERE typeof(file) = 'text' GROUP BY file`
    )
    .all(`-${days} days`, ...scope.params);
  return new Map(rows.map((r) => [r.file, { reads: r.reads, last: r.last }]));
}

/**
 * A restricted user sees only cwds of visible sessions that also pass the on-disk project check,
 * memory dirs of those cwds, no global file, and read counts of visible sessions only.
 */
function scan(db, { days = 30, maxFiles = MAX_FILES, user } = {}) {
  const restricted = !!scopeFor(user);
  const scope = scopeSql(user, "project_key");
  const d = Math.min(Math.max(Number(days) || 30, 1), 365);
  const home = os.homedir();
  const realHome = realOrNull(home);
  const inHome = (p) => p === realHome || p.startsWith(realHome + path.sep);
  const claude = path.join(home, ".claude");

  const cwds = realHome
    ? db
        .prepare(
          `SELECT DISTINCT cwd FROM sessions WHERE cwd IS NOT NULL AND ${scope.sql} LIMIT ${MAX_CWDS}`
        )
        .all(...scope.params)
        .map((r) => r.cwd)
        .filter((c) => typeof c === "string" && path.isAbsolute(c))
        .filter((c) => !restricted || cwdAllowed(user, c))
    : [];
  // ~/.claude/projects/<dir> names are the cwd with "/" and "." turned into "-".
  const label = new Map(cwds.map((c) => [c.replace(/[/.]/g, "-"), path.basename(c)]));

  const candidates = restricted
    ? []
    : [{ p: path.join(claude, "CLAUDE.md"), source: "global", project: "~/.claude" }];
  for (const c of cwds)
    for (const f of PROJECT_FILES)
      candidates.push({ p: path.join(c, f), source: "project", project: path.basename(c) });
  let projectDirs = [];
  try {
    projectDirs = fs.readdirSync(path.join(claude, "projects"));
  } catch {
    // no projects dir
  }
  for (const dir of projectDirs) {
    if (restricted && !label.has(dir)) continue;
    let names;
    try {
      names = fs.readdirSync(path.join(claude, "projects", dir, "memory"));
    } catch {
      continue;
    }
    for (const n of names)
      if (n.endsWith(".md"))
        candidates.push({
          p: path.join(claude, "projects", dir, "memory", n),
          source: "memory",
          project: label.get(dir) || dir,
        });
    if (candidates.length > maxFiles * 4) break;
  }

  const stats = readStats(db, d, sessionIdScopeSql(user, "session_id"));
  const files = [];
  const seen = new Set();
  let truncated = false;
  for (const c of candidates) {
    const real = realHome && realOrNull(c.p);
    if (!real || !inHome(real) || seen.has(real)) continue;
    let st;
    try {
      st = fs.statSync(real);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    if (files.length >= maxFiles) {
      truncated = true;
      break;
    }
    seen.add(real);
    const hit = [stats.get(c.p), real !== c.p && stats.get(real)].filter(Boolean);
    const fm = c.source === "memory" ? frontmatter(real) : {};
    files.push({
      path: c.p,
      source: c.source,
      project: c.project,
      bytes: st.size,
      tokens: Math.round(st.size / CHARS_PER_TOKEN),
      mtime: st.mtime.toISOString(),
      reads: hit.reduce((s, h) => s + h.reads, 0),
      last_read_at:
        hit
          .map((h) => h.last)
          .sort()
          .pop() || null,
      name: fm.name || null,
      description: fm.description || null,
    });
  }
  return { days: d, files, truncated };
}

module.exports = { scan };
