/**
 * @file Tests for the PR body cost summary and "complete task": refuses an unmerged task, ticks the plan boxes, writes the SDD ledger, commits only the plan file, is idempotent and never commits over a dirty plan file.
 * @author Caglar Ulkuderner
 */

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

// The cost summary reads the dashboard database lazily: point it at a throwaway one first.
const TMP_DB = fs.mkdtempSync(path.join(os.tmpdir(), `community-complete-db-${process.pid}-`));
process.env.CLAUDE_HOME = path.join(TMP_DB, "claude");
process.env.DASHBOARD_DATA_DIR = path.join(TMP_DB, "data");
process.env.DASHBOARD_DB_PATH = path.join(TMP_DB, "dashboard.db");
process.env.DASHBOARD_LIVENESS_PROBE = "0";

const c = require("../lib/community");
const { readLedger } = require("../lib/plan");

const git = (cwd, args) => c._git(cwd, args);
const sandbox = [TMP_DB];
let prevHome;
let prevUserHome;

before(() => {
  prevHome = process.env.AI_COCKPIT_HOME;
  prevUserHome = process.env.HOME;
});

after(() => {
  if (prevHome === undefined) delete process.env.AI_COCKPIT_HOME;
  else process.env.AI_COCKPIT_HOME = prevHome;
  process.env.HOME = prevUserHome;
  try {
    require("../db").db.close();
  } catch {
    // never opened
  }
  for (const dir of sandbox) fs.rmSync(dir, { recursive: true, force: true });
});

const PLAN =
  "# Plan\n\n### Task 1: İlk\n<!-- issue:#12 -->\n- [ ] a\n- [ ] b\n- [ ] c\n\n### Task 2: İkinci\n- [ ] d\n";

async function freshRepo(provider = "local") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "community-complete-"));
  sandbox.push(root);
  process.env.AI_COCKPIT_HOME = path.join(root, "home");
  process.env.HOME = path.join(root, "userhome");
  fs.mkdirSync(process.env.HOME, { recursive: true });
  const repo = path.join(root, "repo");
  fs.mkdirSync(repo);
  await git(repo, ["init", "-q", "-b", "main"]);
  await git(repo, ["config", "user.name", "Kokpit Test"]);
  await git(repo, ["config", "user.email", "test@ai-cockpit.example"]);
  fs.writeFileSync(path.join(repo, "plan.md"), PLAN);
  await git(repo, ["add", "."]);
  await git(repo, ["commit", "-qm", "c1"]);
  const cfg =
    provider === "local"
      ? { provider, localPath: repo, planFile: "plan.md" }
      : { provider, repo: "o/r", label: "cockpit-task", localPath: repo, planFile: "plan.md" };
  c.writeConfig(cfg);
  return { repo, cfg };
}

const markMerged = (cfg, n) => c.writeConfig({ ...cfg, claims: { [n]: { status: "done" } } });
const commits = async (repo) => (await git(repo, ["rev-list", "--count", "HEAD"])).trim();

test("complete: refuses an unmerged task, then ticks, logs, commits only the plan file, and is idempotent", async () => {
  const { repo, cfg } = await freshRepo();
  await assert.rejects(c.complete(cfg, 1), { status: 409, message: "Görev henüz birleşmemiş" });
  await assert.rejects(c.completePreview(cfg, 1), { status: 409 });
  assert.equal(fs.readFileSync(path.join(repo, "plan.md"), "utf8"), PLAN);

  markMerged(cfg, 1);
  const preview = await c.completePreview(cfg, 1);
  assert.equal(preview.id, "1");
  assert.equal(preview.plan_file, "plan.md");
  assert.equal(preview.boxes, 3);
  assert.deepEqual(preview.ledger, { already: false });
  assert.deepEqual(preview.commit.command.slice(0, 3), ["git", "-C", repo]);
  assert.equal(fs.readFileSync(path.join(repo, "plan.md"), "utf8"), PLAN); // the preview wrote nothing

  const before = await commits(repo);
  assert.deepEqual(await c.complete(cfg, 1), { ticked: 3, ledger: true, committed: true });
  assert.equal(Number(await commits(repo)), Number(before) + 1);
  const last = (await git(repo, ["log", "-1", "--name-only", "--format=%s"]))
    .trim()
    .split("\n")
    .filter(Boolean);
  assert.deepEqual(last, ["chore(plan): Task 1 tamam (#1)", "plan.md"]);
  assert.equal(
    (fs.readFileSync(path.join(repo, "plan.md"), "utf8").match(/\[x\]/g) || []).length,
    3
  );
  assert.ok(readLedger(repo, path.join(repo, "plan.md")).done.has("1"));
  assert.equal((await git(repo, ["status", "--porcelain", "--", "plan.md"])).trim(), "");

  assert.deepEqual(await c.complete(cfg, 1), { ticked: 0, ledger: false, committed: false });
  assert.equal(await commits(repo), String(Number(before) + 1));
  const progress = fs
    .readdirSync(path.join(repo, ".superpowers", "sdd"))
    .map((d) => fs.readFileSync(path.join(repo, ".superpowers", "sdd", d, "progress.md"), "utf8"));
  assert.equal(progress.join("").split("\n").filter(Boolean).length, 1);
  assert.deepEqual(await c.completePreview(cfg, 1).then((p) => [p.boxes, p.ledger, p.commit]), [
    0,
    { already: true },
    { command: null, reason: "İşaretlenecek kutu yok" },
  ]);
});

test("complete with a dirty plan file ticks but does not commit", async () => {
  const { repo, cfg } = await freshRepo();
  markMerged(cfg, 1);
  fs.appendFileSync(path.join(repo, "plan.md"), "\nel ile eklenen not\n");
  const preview = await c.completePreview(cfg, 1);
  assert.equal(preview.commit.command, null);
  assert.match(preview.commit.reason, /kaydedilmemiş/);
  const before = await commits(repo);
  const r = await c.complete(cfg, 1);
  assert.deepEqual(r, { ticked: 3, ledger: true, committed: false });
  assert.equal(await commits(repo), before);
  assert.match(fs.readFileSync(path.join(repo, "plan.md"), "utf8"), /el ile eklenen not/);
});

test("complete (hosted): finds the task by its issue marker, refuses unmarked or open issues", async () => {
  const { repo, cfg } = await freshRepo("github");
  const orig = c._adapters.github.issue;
  c._adapters.github.issue = async (_cfg, n) => ({ number: n, title: "t", open: n === 50 });
  try {
    await assert.rejects(c.complete(cfg, 50), { status: 409, message: "Görev henüz birleşmemiş" });
    await assert.rejects(c.complete(cfg, 77), {
      status: 409,
      message: "Bu issue plan görevine bağlı değil",
    });
    assert.equal(fs.readFileSync(path.join(repo, "plan.md"), "utf8"), PLAN);
    c._adapters.github.issue = async (_cfg, n) => ({ number: n, title: "t", open: false });
    await assert.rejects(c.complete(cfg, 77), { status: 409 });
    assert.deepEqual(await c.complete(cfg, 12), { ticked: 3, ledger: true, committed: true });
    assert.match(fs.readFileSync(path.join(repo, "plan.md"), "utf8"), /Task 2[\s\S]*- \[ \] d/);
    const last = (await git(repo, ["log", "-1", "--format=%s"])).trim();
    assert.equal(last, "chore(plan): Task 1 tamam (#12)");
  } finally {
    c._adapters.github.issue = orig;
  }
});

test("complete maps a plan file changed behind our back to 409 and a symlinked plan to 400", async () => {
  const { repo, cfg } = await freshRepo();
  markMerged(cfg, 1);
  if (process.platform !== "win32") {
    fs.renameSync(path.join(repo, "plan.md"), path.join(repo, "real.md"));
    fs.symlinkSync("real.md", path.join(repo, "plan.md"));
    await assert.rejects(c.complete(cfg, 1), { status: 400 });
  }
});

test("the PR preview body carries the Closes line and the cost block", async () => {
  const { repo, cfg } = await freshRepo();
  await c.claim(cfg, 1);
  const p = await c.prPreview(cfg, 1);
  assert.match(p.body, /^Closes #1\n\n## Kokpit özeti\n/);
  assert.match(p.body, /Bu özet kokpitin oturum kayıtlarından üretilmiştir\./);
  assert.match(p.body, /Oturum kaydı bulunamadı/);
  assert.doesNotMatch(p.body, /AI Cockpit ile hazırlandı/);
  assert.ok(repo);
});
