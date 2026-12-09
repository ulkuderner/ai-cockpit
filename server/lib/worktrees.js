/**
 * @file Git worktrees of the repos the cockpit knows (flow runs, Run Agent runs, the community clone):
 * branch, ahead/behind, dirty, merged, age and the flow run that worked there, plus a guarded remove
 * that only takes a listed, clean, merged, idle, non-main worktree. Git runs through execFile with an
 * argument array, a scrubbed environment and repo-config command execution switched off.
 * @author Caglar Ulkuderner
 */

const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { gitSafeEnv } = require("./git-env");
const { workRepo } = require("./plan");
const community = require("./community");

const pexec = promisify(execFile);
const realGit = async (cwd, args) =>
  (
    await pexec("git", ["-C", cwd, ...args], {
      env: gitSafeEnv(),
      timeout: 30_000,
      maxBuffer: 8 * 1024 * 1024,
    })
  ).stdout;
let runner = realGit;
// A repo's own config could run commands (core.fsmonitor, hooks): switch them off on every call.
const SAFE = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"];
const git = (cwd, args) => runner(cwd, [...SAFE, ...args]);
const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
// Statuses of runs that may still be writing in their working directory.
const LIVE_FLOW = ["running", "gate"];
const LIVE_RUN = ["running", "spawning"];
const real = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
};

/** Pure: `git worktree list --porcelain` output to entries; the first is the main worktree. */
function parsePorcelain(text) {
  return text
    .split(/\n\s*\n/)
    .map((block) => {
      const w = {};
      for (const line of block.split("\n")) {
        const [key, ...rest] = line.split(" ");
        const val = rest.join(" ");
        if (key === "worktree") w.path = val;
        else if (key === "HEAD") w.head = val;
        else if (key === "branch") w.branch = val.replace(/^refs\/heads\//, "");
        else if (["detached", "bare", "locked", "prunable"].includes(key)) w[key] = true;
      }
      return w;
    })
    .filter((w) => w.path);
}

/** Repo roots the cockpit already knows, deduplicated by real path. */
function knownRepos(db) {
  const cands = [
    ...db.prepare("SELECT DISTINCT repo AS p FROM flow_runs").all(),
    ...db.prepare("SELECT DISTINCT cwd AS p FROM dashboard_runs").all(),
  ].map((r) => r.p);
  const lp = community.readConfig()?.localPath;
  if (lp) cands.push(lp);
  const out = new Map();
  for (const c of cands) {
    if (!c || !path.isAbsolute(c) || !fs.existsSync(c)) continue;
    const r = workRepo(c);
    if (r) out.set(real(r), r);
  }
  return [...out.keys()];
}

/** Oldest flow run per working directory (real path): the run that worked in that worktree first. */
function runsByCwd(db) {
  const map = new Map();
  const rows = db
    .prepare("SELECT id, flow, status, cwd FROM flow_runs ORDER BY started_at DESC")
    .all();
  for (const r of rows) map.set(real(r.cwd), { id: r.id, flow: r.flow, status: r.status });
  return map;
}

/** Real paths a live flow run or Run Agent run is still working in. */
function busyPaths(db) {
  const q = (list) => list.map(() => "?").join(",");
  const rows = [
    ...db
      .prepare(`SELECT cwd, repo FROM flow_runs WHERE status IN (${q(LIVE_FLOW)})`)
      .all(...LIVE_FLOW),
    ...db
      .prepare(`SELECT cwd FROM dashboard_runs WHERE status IN (${q(LIVE_RUN)})`)
      .all(...LIVE_RUN),
  ];
  return new Set(
    rows
      .flatMap((r) => [r.cwd, r.repo])
      .filter(Boolean)
      .map(real)
  );
}

/** The repo's default branch: origin/HEAD if the remote names one, else local main, else master. */
async function defaultBranch(repo) {
  const origin = await git(repo, [
    "symbolic-ref",
    "--quiet",
    "--short",
    "refs/remotes/origin/HEAD",
  ]).then(
    (s) => s.trim() || null,
    () => null
  );
  if (origin) return origin;
  for (const b of ["main", "master"]) {
    const ok = await git(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${b}`]).then(
      () => true,
      () => false
    );
    if (ok) return b;
  }
  return null;
}

async function describe(w, i, defBranch, runs, busy) {
  const main = i === 0;
  const out = {
    path: w.path,
    branch: w.branch || null,
    head: w.head || null,
    main,
    detached: !!w.detached,
    locked: !!w.locked,
    missing: !!w.prunable || !fs.existsSync(w.path),
    dirty: null,
    upstream: null,
    base: null,
    ahead: null,
    behind: null,
    merged: false,
    ignored: null,
    created_at: null,
    run: runs.get(real(w.path)) || null,
    busy: busy.has(real(w.path)),
    removable: false,
  };
  if (w.bare || out.missing) return out;
  const st = fs.statSync(path.join(w.path, ".git"));
  out.created_at = new Date(st.birthtimeMs || st.mtimeMs).toISOString();
  const status = (await git(w.path, ["status", "--porcelain", "--ignored"]))
    .split("\n")
    .filter(Boolean);
  out.dirty = status.some((l) => !l.startsWith("!! "));
  // `worktree remove` deletes ignored files too; a symlink (shared node_modules) only loses the link.
  out.ignored = status.filter((l) => {
    if (!l.startsWith("!! ")) return false;
    try {
      return !fs.lstatSync(path.join(w.path, l.slice(3).replace(/\/$/, ""))).isSymbolicLink();
    } catch {
      return true;
    }
  }).length;
  out.upstream = await git(w.path, ["rev-parse", "--abbrev-ref", "@{upstream}"]).then(
    (s) => s.trim() || null,
    () => null
  );
  out.base = out.upstream || (main ? null : defBranch);
  if (out.base && w.head) {
    const [ahead, behind] = (
      await git(w.path, ["rev-list", "--left-right", "--count", `HEAD...${out.base}`])
    )
      .trim()
      .split(/\s+/)
      .map(Number);
    Object.assign(out, { ahead, behind });
  }
  // A HEAD equal to the default branch tip (no commits of its own) counts as merged.
  if (!main && w.branch && defBranch && w.head)
    out.merged = await git(w.path, ["merge-base", "--is-ancestor", w.head, defBranch]).then(
      () => true,
      () => false
    );
  out.removable = !main && !out.locked && !out.busy && out.dirty === false && out.merged;
  return out;
}

/** Every known repo with its worktrees; a repo git cannot read reports `error` instead. */
async function listAll(db) {
  const runs = runsByCwd(db);
  const busy = busyPaths(db);
  return Promise.all(
    knownRepos(db).map(async (repo) => {
      try {
        const entries = parsePorcelain(await git(repo, ["worktree", "list", "--porcelain"]));
        const mainBranch = entries[0]?.branch || null;
        const defBranch = await defaultBranch(repo);
        const worktrees = await Promise.all(
          entries.map((w, i) => describe(w, i, defBranch, runs, busy))
        );
        return { repo, main_branch: mainBranch, default_branch: defBranch, worktrees };
      } catch {
        return { repo, main_branch: null, worktrees: [], error: "git worktree list okunamadı" };
      }
    })
  );
}

/** Removes one listed worktree after re-checking it is clean, merged, idle and not the main one. */
async function remove(db, wanted) {
  if (typeof wanted !== "string" || !path.isAbsolute(wanted))
    throw fail(400, "INVALID_PATH", "Geçersiz yol");
  for (const r of await listAll(db)) {
    const w = r.worktrees.find((x) => x.path === wanted);
    if (!w) continue;
    if (w.main) throw fail(400, "INVALID_INPUT", "Ana worktree silinemez");
    if (w.busy) throw fail(409, "CONFLICT", "Bu worktree'de çalışan bir koşu var");
    if (!w.removable) throw fail(409, "CONFLICT", "Yalnız temiz ve birleşmiş worktree silinebilir");
    // Never --force: git itself refuses again if anything changed since the check.
    await git(r.repo, ["worktree", "remove", w.path]).catch((e) => {
      throw fail(409, "CONFLICT", (e.stderr || "").trim() || "git worktree remove başarısız");
    });
    return { removed: w.path };
  }
  throw fail(400, "INVALID_PATH", "Listede olmayan worktree");
}

module.exports = {
  parsePorcelain,
  knownRepos,
  listAll,
  remove,
  // Test hook: tests must not spawn git, so they inject a fake runner (cwd, args) => stdout.
  __setGit: (fn) => {
    runner = fn || realGit;
  },
};
