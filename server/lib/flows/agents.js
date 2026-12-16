/**
 * @file agents.js
 * @description Agent and script adapters for the flow (akislar) executor.
 * @author Caglar Ulkuderner
 */
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");

const POLL_MS = 2000;
const TIMEOUT_EXIT = 124;

// Spawns a command, streams stdout+stderr into logPath, resolves with its exit code.
// Kills the child's whole process group (npm test spawns its own children), SIGKILL after a grace period.
function killGroup(child) {
  const send = (sig) => {
    try {
      if (process.platform === "win32") child.kill(sig);
      else process.kill(-child.pid, sig);
    } catch {
      /* already gone */
    }
  };
  send("SIGTERM");
  setTimeout(() => send("SIGKILL"), 5000).unref();
}

function appendNoFollow(file, text) {
  const { O_WRONLY, O_APPEND, O_NOFOLLOW } = fs.constants;
  try {
    const fd = fs.openSync(file, O_WRONLY | O_APPEND | O_NOFOLLOW);
    try {
      fs.writeSync(fd, text);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    /* a log that became a symlink is not written to */
  }
}

function spawnLogged(cmd, args, opts, logPath, timeoutMs) {
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  // The log dir is agent-writable: a planted symlink must not turn the host's write into one elsewhere.
  const { O_WRONLY, O_CREAT, O_TRUNC, O_NOFOLLOW } = fs.constants;
  const log = fs.createWriteStream(null, {
    fd: fs.openSync(logPath, O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW, 0o644),
  });
  // stdin ignored: `opencode run` reads a piped stdin until EOF and would hang forever on an open pipe.
  const child = spawn(cmd, args, {
    ...opts,
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  let timedOut = false;
  const promise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child);
    }, timeoutMs);
    child.on("error", (err) => {
      clearTimeout(timer);
      log.end();
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      log.end(() => resolve({ exitCode: timedOut ? TIMEOUT_EXIT : (code ?? 1) }));
    });
  });
  return { promise, kill: () => killGroup(child) };
}

// model "auto": the supervisor starts the chain (and stamps owner per link); the poll follows
// the handoff successor so one timer and one kill cover the whole chain.
function runClaudeAuto({ prompt, cwd, timeoutMs, headroomProject, ownerUserId }, deps) {
  const spawner = deps.spawner || require("../run-spawner");
  const supervisor = deps.supervisor || require("../routing-supervisor");
  const resolveChain = deps.resolveChain || require("../routing").resolveChain;
  let cur = null;
  let timer;
  let poll;
  let done = false;
  let settle;
  const sid = () => (cur ? (spawner.getRun(cur)?.sessionId ?? null) : null);
  // A handoff may have happened since the last poll: walk to the live tail before killing.
  const killTail = () => {
    let n;
    if (cur) supervisor.abortChain?.(cur); // stops a handoff still being prepared
    while (cur && (n = supervisor.successor(cur))) cur = n;
    if (cur) spawner.killRun(cur);
  };
  const finish = (exitCode) => {
    if (done) return;
    done = true;
    clearInterval(poll);
    clearTimeout(timer);
    settle({ exitCode, sessionId: sid() });
  };
  const promise = new Promise((resolve, reject) => {
    settle = resolve;
    supervisor
      .startChain({
        chain: resolveChain({ cwd, runKind: "flow_step" }),
        cwd,
        runKind: "flow_step",
        prompt,
        mode: "headless",
        permissionMode: "acceptEdits",
        headroomProject,
        ownerUserId,
      })
      .then((h) => {
        if (done) return spawner.killRun(h.id);
        cur = h.id;
        poll = setInterval(() => {
          const r = spawner.getRun(cur);
          if (!r) return finish(1);
          if (!["completed", "error", "killed"].includes(r.status)) return;
          const next = supervisor.successor(cur);
          if (next) cur = next;
          else finish(r.exitCode ?? 1);
        }, POLL_MS);
        // The timeout starts once startChain has resolved (the first link is up).
        timer = setTimeout(() => {
          killTail();
          finish(TIMEOUT_EXIT);
        }, timeoutMs);
      }, reject);
  });
  const kill = () => {
    killTail();
    finish(1);
  };
  return { promise, kill };
}

function runClaude(opts, deps = {}) {
  if (opts.model === "auto") return runClaudeAuto(opts, deps);
  const { prompt, cwd, model, timeoutMs, headroomProject, ownerUserId = null } = opts;
  const spawner = deps.spawner || require("../run-spawner");
  let handle;
  let timer;
  let poll;
  let settle;
  const promise = new Promise((resolve, reject) => {
    settle = resolve;
    try {
      handle = spawner.spawnRun({
        prompt,
        mode: "headless",
        cwd,
        model,
        permissionMode: "acceptEdits",
        headroomProject,
      });
    } catch (err) {
      return reject(err);
    }
    require("../users").stampRun("dashboard_runs", handle.id, { ownerUserId, cwd });
    const finish = (exitCode) => {
      clearInterval(poll);
      clearTimeout(timer);
      resolve({ exitCode, sessionId: spawner.getRun(handle.id)?.sessionId ?? null });
    };
    poll = setInterval(() => {
      const h = spawner.getRun(handle.id);
      // handle is reaped 5 min after exit; a missing handle means it already ended
      if (!h) return finish(1);
      if (["completed", "error", "killed"].includes(h.status)) finish(h.exitCode ?? 1);
    }, POLL_MS);
    timer = setTimeout(() => {
      spawner.killRun(handle.id);
      finish(TIMEOUT_EXIT);
    }, timeoutMs);
  });
  const kill = () => {
    if (!handle) return;
    clearInterval(poll);
    clearTimeout(timer);
    spawner.killRun(handle.id);
    settle({ exitCode: 1, sessionId: spawner.getRun(handle.id)?.sessionId ?? null });
  };
  return { promise, kill };
}

// The thread id Codex prints first with --json is the session id cockpit stores its token rows under.
function codexThreadId(logPath) {
  try {
    const m = fs
      .readFileSync(logPath, "utf8")
      .match(/"type":"thread\.started","thread_id":"([^"]+)"/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

// Folders a commit writes to. Never the whole git dir: hooks/ and config there run code outside the sandbox.
// `repo` is trusted (fixed when the run started, the flow approval is bound to it); `.git` and
// everything under the worktree's own git dir are agent-writable, so each path is checked by realpath.
function gitWriteDirs(cwd, repo) {
  try {
    const real = (p) => fs.realpathSync(p);
    const plainDir = (p) => {
      const st = fs.lstatSync(p);
      return st.isDirectory() && !st.isSymbolicLink();
    };
    const common = real(path.join(repo, ".git"));
    if (!fs.statSync(common).isDirectory()) return [];
    const dirs = ["objects", "refs", "logs"]
      .map((d) => path.join(common, d))
      .filter((d) => fs.existsSync(d) && plainDir(d) && real(d) === d);
    if (real(cwd) === real(repo)) return dirs;
    // A worktree: its `.git` file names <common>/worktrees/<name>, whose `gitdir` file points back here.
    const dotGit = fs.lstatSync(path.join(cwd, ".git"));
    if (!dotGit.isFile() || dotGit.isSymbolicLink()) return [];
    const m = fs.readFileSync(path.join(cwd, ".git"), "utf8").match(/^gitdir:\s*(.+)$/m);
    if (!m) return [];
    const own = real(path.resolve(cwd, m[1].trim()));
    if (path.dirname(own) !== path.join(common, "worktrees") || !plainDir(own)) return [];
    const back = fs.readFileSync(path.join(own, "gitdir"), "utf8").trim();
    if (real(path.resolve(own, back)) !== real(path.join(cwd, ".git"))) return [];
    return [...dirs, own];
  } catch {
    return [];
  }
}

// Files a later git run outside the sandbox trusts: `.git` names the git dir, `commondir` the shared one,
// `config.worktree` can set hooks. The granted worktree dir holds the last two; --add-dir takes only folders.
function guardFiles(cwd, dirs, repo) {
  // A confirmed main checkout: `.git` is the repo itself, never snapshotted or touched.
  let main = false;
  try {
    main =
      fs.realpathSync(cwd) === fs.realpathSync(repo) &&
      fs.lstatSync(path.join(cwd, ".git")).isDirectory();
  } catch {
    /* not confirmed: guard */
  }
  const own = dirs.find((d) => path.basename(path.dirname(d)) === "worktrees");
  const files = main ? [] : [path.join(cwd, ".git")];
  if (own)
    files.push(
      path.join(own, "commondir"),
      path.join(own, "config.worktree"),
      path.join(own, "gitdir")
    );
  return files;
}
const snapshot = (files) =>
  files.map((f) => {
    try {
      const st = fs.lstatSync(f);
      return st.isFile() ? { f, text: fs.readFileSync(f) } : { f, odd: true };
    } catch {
      return { f, text: null };
    }
  });
// Puts every guarded file back as it was; returns the ones the agent had changed.
// Each file on its own: one failure must not leave the rest unchecked. A file it cannot restore is reported too.
function restore(before) {
  const changed = [];
  for (const { f, text, odd } of before) {
    // Not a regular file before the step: nothing safe to put back, and never delete what was there.
    if (odd) continue;
    try {
      const now = snapshot([f])[0];
      const same =
        !odd &&
        !now.odd &&
        (now.text === null ? text === null : text !== null && now.text.equals(text));
      if (same) continue;
      changed.push(f);
      fs.rmSync(f, { recursive: true, force: true });
      if (text != null) fs.writeFileSync(f, text, { flag: "wx" });
    } catch {
      changed.push(`${f} (geri yazılamadı)`);
    }
  }
  return changed;
}

/** argv for a flow's `codex exec` step; the Headroom override comes first, as a root option. */
function codexArgs({ cwd, dirs, model, prompt, project }) {
  const args = [...require("../headroom/route-env").routing("codex", { project }).args];
  args.push("exec", "--json", "-C", cwd, "-s", "workspace-write");
  for (const d of dirs) args.push("--add-dir", d);
  if (model) args.push("-m", model);
  args.push("--", prompt);
  return args;
}

function runCodex({ model, prompt, cwd, repo, logPath, timeoutMs, headroomProject }) {
  const dirs = repo ? gitWriteDirs(cwd, repo) : [];
  const args = codexArgs({ cwd, dirs, model, prompt, project: headroomProject });
  const before = snapshot(guardFiles(cwd, dirs, repo));
  const { promise, kill } = spawnLogged("codex", args, { cwd }, logPath, timeoutMs);
  return {
    promise: promise.then((r) => {
      const changed = restore(before);
      if (changed.length)
        appendNoFollow(
          logPath,
          `\n[kokpit] Ajan git yönlendirme dosyalarını değiştirdi, geri alındı: ${changed.join(", ")}\n`
        );
      return { exitCode: changed.length ? 1 : r.exitCode, sessionId: codexThreadId(logPath) };
    }),
    kill,
  };
}

function runAgent({
  ajan,
  model,
  prompt,
  cwd,
  repo,
  logPath,
  timeoutMs,
  headroomProject,
  ownerUserId,
}) {
  if (ajan === "claude")
    return runClaude({ prompt, cwd, model, timeoutMs, headroomProject, ownerUserId });
  if (ajan === "codex")
    return runCodex({ model, prompt, cwd, repo, logPath, timeoutMs, headroomProject });
  if (ajan !== "opencode") throw new Error(`Desteklenmeyen ajan: ${ajan}`);
  const args = [
    "run",
    "--dir",
    cwd,
    "-m",
    model,
    "--agent",
    "build",
    "--auto", // opencode 1.19 name for auto-approving tool permissions; runs only in the task worktree
    // A role file may start with "---" front matter: never let the message parse as an option.
    prompt.startsWith("-") ? `\n${prompt}` : prompt,
  ];
  const { promise, kill } = spawnLogged("opencode", args, { cwd }, logPath, timeoutMs);
  return { promise: promise.then((r) => ({ ...r, sessionId: null })), kill };
}

function runScript({ komut, cwd, logPath, timeoutMs }) {
  return spawnLogged(komut, [], { shell: true, cwd }, logPath, timeoutMs);
}

// Prices a session's token rows with the same rules and row shape the pricing route uses.
function sessionCostUsd(db, sessionId) {
  if (!sessionId) return 0;
  const { calculateCost } = require("../../routes/pricing");
  const rows = db
    .prepare(
      `SELECT model, speed, inference_geo, service_tier, context_size,
        SUM(input_tokens + baseline_input) AS input_tokens,
        SUM(output_tokens + baseline_output) AS output_tokens,
        SUM(cache_read_tokens + baseline_cache_read) AS cache_read_tokens,
        SUM(cache_write_tokens + baseline_cache_write) AS cache_write_tokens,
        SUM(cache_write_1h_tokens + baseline_cache_write_1h) AS cache_write_1h_tokens,
        SUM(web_search_requests + baseline_web_search) AS web_search_requests,
        SUM(web_fetch_requests + baseline_web_fetch) AS web_fetch_requests,
        SUM(code_execution_requests + baseline_code_execution) AS code_execution_requests
       FROM token_usage WHERE session_id = ?
       GROUP BY model, speed, inference_geo, service_tier, context_size`
    )
    .all(sessionId);
  if (!rows.length) return 0;
  const rules = db.prepare("SELECT * FROM model_pricing").all();
  return calculateCost(rows, rules).total_cost || 0;
}

module.exports = {
  codexArgs,
  runAgent,
  runClaude,
  runScript,
  sessionCostUsd,
  codexThreadId,
  gitWriteDirs,
  guardFiles,
  snapshot,
  restore,
};
