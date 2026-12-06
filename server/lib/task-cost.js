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

const COLUMNS = "id, provider, source, model, cwd, metadata, transcript_path, started_at, ended_at";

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

module.exports = { branchOfSession, bindSession, sessionsForTask };
