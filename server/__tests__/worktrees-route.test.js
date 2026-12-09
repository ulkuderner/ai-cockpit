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
// a fake runner answers from this table and records every call.
const trees = {
  [repo]: { head: "h-main", branch: "main" },
  [wt("merged")]: { head: "h-merged", branch: "task/merged", merged: true },
  [wt("dirty")]: { head: "h-dirty", branch: "task/dirty", merged: true, dirty: true },
  [wt("ahead")]: { head: "h-ahead", branch: "task/ahead", ahead: 1 },
};
const calls = [];
async function fakeGit(cwd, args) {
  calls.push([cwd, ...args]);
  const cmd = args.join(" ");
  const t = trees[cwd];
  if (cmd === "worktree list --porcelain")
    return Object.entries(trees)
      .map(([p, w]) => `worktree ${p}\nHEAD ${w.head}\nbranch refs/heads/${w.branch}\n`)
      .join("\n");
  if (cmd === "status --porcelain") return t.dirty ? " M x.txt\n" : "";
  if (args[0] === "rev-parse") throw Object.assign(new Error("no upstream"), { stderr: "" });
  if (cmd === "rev-list --left-right --count HEAD...main") return `${t.ahead || 0}\t0\n`;
  if (args[0] === "merge-base") {
    const w = Object.values(trees).find((x) => x.head === args[2]);
    if (w && w.merged) return "";
    throw Object.assign(new Error("not ancestor"), { stderr: "" });
  }
  if (args[0] === "worktree" && args[1] === "remove") {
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
  for (const name of ["merged", "dirty", "ahead"]) {
    fs.mkdirSync(wt(name));
    fs.writeFileSync(
      path.join(wt(name), ".git"),
      `gitdir: ${path.join(repo, ".git", "worktrees", name)}\n`
    );
  }
  worktrees.__setGit(fakeGit);

  db.prepare(
    `INSERT INTO flow_runs (id, repo, cwd, flow, flow_json, status, started_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run("run-1", repo, wt("ahead"), "ozellik", "{}", "done", "2026-12-01T10:00:00.000Z");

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
  assert.equal(w[repo].branch, "main");
  assert.equal(w[repo].removable, false);

  assert.equal(w[wt("merged")].branch, "task/merged");
  assert.equal(w[wt("merged")].dirty, false);
  assert.equal(w[wt("merged")].merged, true);
  assert.equal(w[wt("merged")].removable, true);
  assert.equal(w[wt("merged")].base, "main");
  assert.equal(w[wt("merged")].ahead, 0);
  assert.equal(w[wt("merged")].behind, 0);
  assert.ok(Date.parse(w[wt("merged")].created_at) > 0);

  assert.equal(w[wt("dirty")].dirty, true);
  assert.equal(w[wt("dirty")].removable, false);

  assert.equal(w[wt("ahead")].merged, false);
  assert.equal(w[wt("ahead")].ahead, 1);
  assert.equal(w[wt("ahead")].removable, false);
  assert.deepEqual(w[wt("ahead")].run, { id: "run-1", flow: "ozellik", status: "done" });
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
  assert.deepEqual(mutating, [[repo, "worktree", "remove", wt("merged")]]);
  const w = await list();
  assert.equal(w[wt("merged")], undefined);
});
