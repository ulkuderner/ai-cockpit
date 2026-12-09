/**
 * @file worktrees-route.test.js
 * @description Route tests for the worktree panel: GET /api/worktrees lists the worktrees of repos the
 * cockpit knows (flow runs, Run Agent runs, the community clone) with branch, ahead/behind, dirty,
 * merged and the run that worked there; POST /api/worktrees/remove removes only a listed, clean,
 * merged, non-main worktree (never --force, never deletes the branch) behind the same-origin guard.
 * @author Caglar Ulkuderner
 */

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const express = require("express");

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "worktrees-route-")));
process.env.CLAUDE_HOME = path.join(root, "claude");
process.env.DASHBOARD_CODEX_HOME = path.join(root, "codex");
process.env.DASHBOARD_DATA_DIR = path.join(root, "data");
process.env.DASHBOARD_DB_PATH = path.join(root, "test.db");
process.env.AI_COCKPIT_HOME = path.join(root, "cockpit");
const { db } = require("../db");
const worktrees = require("../lib/worktrees");
const router = require("../routes/worktrees");

const repo = path.join(root, "app");
const wt = (name) => path.join(root, `app-${name}`);

// Tests never spawn git (a leaked GIT_DIR from the pre-commit hook would hit the real repo):
// a fake runner answers from this table and records every call. The main worktree is checked out
// on a feature branch: "merged" must still be judged against the repo's default branch.
const trees = {
  [repo]: { head: "h-main", branch: "feat/x" },
  [wt("merged")]: {
    head: "h-merged",
    branch: "task/merged",
    merged: true,
    ignored: ["dist/", ".env", "node_modules"],
  },
  [wt("dirty")]: { head: "h-dirty", branch: "task/dirty", merged: true, dirty: true },
  [wt("ahead")]: { head: "h-ahead", branch: "task/ahead", ahead: 1 },
  [wt("busy")]: { head: "h-busy", branch: "task/busy", merged: true },
};
const SAFE = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"];
const state = { originHead: null, failRemove: null };
const defaultBase = () => state.originHead || "main";
const calls = [];
async function fakeGit(cwd, raw) {
  calls.push([cwd, ...raw]);
  if (raw.slice(0, SAFE.length).join(" ") !== SAFE.join(" ")) throw new Error("unsafe git call");
  const args = raw.slice(SAFE.length);
  const cmd = args.join(" ");
  const t = trees[cwd];
  if (cmd === "worktree list --porcelain")
    return Object.entries(trees)
      .map(([p, w]) => `worktree ${p}\nHEAD ${w.head}\nbranch refs/heads/${w.branch}\n`)
      .join("\n");
  if (cmd === "symbolic-ref --quiet --short refs/remotes/origin/HEAD") {
    if (state.originHead) return `${state.originHead}\n`;
    throw Object.assign(new Error("no origin HEAD"), { stderr: "" });
  }
  if (cmd === "rev-parse --verify --quiet refs/heads/main") return "h-main-tip\n";
  if (cmd === "status --porcelain --ignored")
    return (t.dirty ? " M x.txt\n" : "") + (t.ignored || []).map((p) => `!! ${p}\n`).join("");
  if (args[0] === "rev-parse") throw Object.assign(new Error("no upstream"), { stderr: "" });
  if (cmd === `rev-list --left-right --count HEAD...${defaultBase()}`)
    return `${t.ahead || 0}\t0\n`;
  if (args[0] === "merge-base") {
    const w = Object.values(trees).find((x) => x.head === args[2]);
    if (w && w.merged && args[3] === defaultBase()) return "";
    throw Object.assign(new Error("not ancestor"), { stderr: "" });
  }
  if (args[0] === "worktree" && args[1] === "remove") {
    if (state.failRemove)
      throw Object.assign(new Error("exit 128"), { stderr: `${state.failRemove}\n` });
    fs.rmSync(args[2], { recursive: true, force: true });
    delete trees[args[2]];
    return "";
  }
  throw new Error(`unexpected git ${cmd}`);
}

let server;
let base;

before(async () => {
  fs.mkdirSync(path.join(repo, ".git", "worktrees"), { recursive: true });
  for (const name of ["merged", "dirty", "ahead", "busy"]) {
    fs.mkdirSync(wt(name));
    fs.writeFileSync(
      path.join(wt(name), ".git"),
      `gitdir: ${path.join(repo, ".git", "worktrees", name)}\n`
    );
  }
  // node_modules is a symlink: removing the worktree only drops the link, so it is not counted.
  fs.symlinkSync(root, path.join(wt("merged"), "node_modules"));
  worktrees.__setGit(fakeGit);

  db.prepare(
    `INSERT INTO flow_runs (id, repo, cwd, flow, flow_json, status, started_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run("run-1", repo, wt("ahead"), "ozellik", "{}", "done", "2026-12-01T10:00:00.000Z");
  db.prepare(
    `INSERT INTO flow_runs (id, repo, cwd, flow, flow_json, status, started_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run("run-2", repo, wt("busy"), "ozellik", "{}", "running", "2026-12-02T10:00:00.000Z");

  const app = express();
  app.use(express.json());
  app.use("/api/worktrees", router);
  await new Promise((r) => (server = app.listen(0, "127.0.0.1", r)));
  base = `http://127.0.0.1:${server.address().port}/api/worktrees`;
});

after(() => {
  worktrees.__setGit(null);
  server.close();
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const list = async () => {
  const res = await fetch(base);
  assert.equal(res.status, 200);
  const body = await res.json();
  const r = body.repos.find((x) => x.repo === repo);
  assert.ok(r, "known repo is listed");
  return Object.fromEntries(r.worktrees.map((w) => [w.path, w]));
};
const remove = (p, headers = {}) =>
  fetch(`${base}/remove`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ path: p }),
  });

test("lists worktrees with branch, dirty, merged, ahead/behind and the run", async () => {
  const w = await list();
  assert.equal(w[repo].main, true);
  assert.equal(w[repo].branch, "feat/x");
  assert.equal(w[repo].removable, false);

  assert.equal(w[wt("merged")].branch, "task/merged");
  assert.equal(w[wt("merged")].dirty, false);
  assert.equal(w[wt("merged")].merged, true);
  assert.equal(w[wt("merged")].removable, true);
  assert.equal(w[wt("merged")].base, "main");
  assert.equal(w[wt("merged")].busy, false);
  assert.equal(w[wt("merged")].ignored, 2);
  assert.equal(w[wt("merged")].ahead, 0);
  assert.equal(w[wt("merged")].behind, 0);
  assert.ok(Date.parse(w[wt("merged")].created_at) > 0);

  assert.equal(w[wt("dirty")].dirty, true);
  assert.equal(w[wt("dirty")].removable, false);

  assert.equal(w[wt("ahead")].merged, false);
  assert.equal(w[wt("ahead")].ahead, 1);
  assert.equal(w[wt("ahead")].removable, false);
  assert.deepEqual(w[wt("ahead")].run, { id: "run-1", flow: "ozellik", status: "done" });

  // Merged and clean, but a flow run is still working there.
  assert.equal(w[wt("busy")].merged, true);
  assert.equal(w[wt("busy")].busy, true);
  assert.equal(w[wt("busy")].removable, false);
});

test("every git call disables fsmonitor and hooks before the subcommand", async () => {
  await list();
  assert.ok(calls.length > 0);
  for (const c of calls) assert.deepEqual(c.slice(1, 1 + SAFE.length), SAFE, c.join(" "));
});

test("merged is judged against origin/HEAD when the remote names a default branch", async () => {
  state.originHead = "origin/main";
  try {
    const w = await list();
    assert.equal(w[wt("merged")].base, "origin/main");
    assert.equal(w[wt("merged")].merged, true);
    assert.equal(w[wt("merged")].removable, true);
  } finally {
    state.originHead = null;
  }
});

test("remove re-checks running runs at POST time and returns a structured error", async () => {
  assert.equal((await list())[wt("merged")].removable, true);
  db.prepare(
    "INSERT INTO dashboard_runs (id, mode, cwd, status) VALUES ('d-1', 'headless', ?, 'spawning')"
  ).run(wt("merged"));
  try {
    const res = await remove(wt("merged"));
    assert.equal(res.status, 409);
    const body = await res.json();
    assert.equal(body.error.code, "CONFLICT");
    assert.equal(typeof body.error.message, "string");
    assert.ok(fs.existsSync(wt("merged")));
  } finally {
    db.prepare("DELETE FROM dashboard_runs WHERE id = 'd-1'").run();
  }
  assert.equal((await remove(wt("busy"))).status, 409);
});

test("git's own refusal reaches the client as error.message", async () => {
  state.failRemove = "fatal: worktree contains modified or untracked files";
  try {
    const res = await remove(wt("merged"));
    assert.equal(res.status, 409);
    assert.deepEqual(await res.json(), {
      error: { code: "CONFLICT", message: "fatal: worktree contains modified or untracked files" },
    });
  } finally {
    state.failRemove = null;
  }
});

test("remove refuses cross-origin requests", async () => {
  const res = await remove(wt("merged"), { origin: "https://evil.example" });
  assert.equal(res.status, 403);
  assert.ok(fs.existsSync(wt("merged")));
});

test("remove refuses the main worktree, unlisted paths and unsafe worktrees", async () => {
  assert.equal((await remove(repo)).status, 400);
  assert.equal((await remove(path.join(root, "elsewhere"))).status, 400);
  assert.equal((await remove("--force")).status, 400);
  assert.equal((await remove(wt("dirty"))).status, 409);
  assert.equal((await remove(wt("ahead"))).status, 409);
  assert.ok(fs.existsSync(wt("dirty")));
  assert.ok(fs.existsSync(wt("ahead")));
});

test("remove deletes a clean merged worktree but keeps its branch", async () => {
  const res = await remove(wt("merged"));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { removed: wt("merged") });
  assert.equal(fs.existsSync(wt("merged")), false);
  // never --force, never a branch deletion
  const mutating = calls.filter((c) => c.includes("remove") || c.includes("branch"));
  assert.deepEqual(mutating.at(-1), [repo, ...SAFE, "worktree", "remove", wt("merged")]);
  assert.ok(mutating.every((c) => !c.includes("--force")));
  const w = await list();
  assert.equal(w[wt("merged")], undefined);
});
