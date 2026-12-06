/**
 * @file Tests for the per-repo data label and its enforcement.
 * @author Caglar Ulkuderner
 */

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const c = require("../lib/community");
const {
  repoKey,
  getLabel,
  setLabel,
  setEnforceUnlabeled,
  enforceLabel,
} = require("../lib/repo-label");

// Git only through the production runner: this file spawns nothing itself.
const git = (cwd, args) => c._git(cwd, args);
let root, prevHome, tmpRepo, wt, freshRepo, plain;

before(async () => {
  prevHome = process.env.AI_COCKPIT_HOME;
  root = fs.mkdtempSync(path.join(os.tmpdir(), "repo-label-"));
  process.env.AI_COCKPIT_HOME = path.join(root, "home");
  const mk = async (name) => {
    const d = path.join(root, name);
    fs.mkdirSync(d);
    await git(d, ["init", "-q", "-b", "main"]);
    await git(d, ["config", "user.name", "Kokpit Test"]);
    await git(d, ["config", "user.email", "test@ai-cockpit.example"]);
    fs.writeFileSync(path.join(d, "a.txt"), "a");
    await git(d, ["add", "a.txt"]);
    await git(d, ["commit", "-q", "-m", "init"]);
    return d;
  };
  tmpRepo = await mk("repo");
  freshRepo = await mk("fresh");
  wt = path.join(root, "wt");
  await git(tmpRepo, ["worktree", "add", wt, "-b", "task/1-x"]);
  plain = path.join(root, "plain");
  fs.mkdirSync(plain);
});

after(() => {
  if (prevHome === undefined) delete process.env.AI_COCKPIT_HOME;
  else process.env.AI_COCKPIT_HOME = prevHome;
  fs.rmSync(root, { recursive: true, force: true });
});

const modelsFile = () => path.join(process.env.AI_COCKPIT_HOME, "models.json");

test("default is local-only, explicit cloud-ok is read from the cockpit store", () => {
  assert.deepEqual(getLabel(tmpRepo), { label: "local-only", explicit: false, hint: null });
  setLabel(tmpRepo, "cloud-ok");
  assert.deepEqual(getLabel(tmpRepo), { label: "cloud-ok", explicit: true, hint: null });
  const saved = fs.readFileSync(modelsFile(), "utf8");
  fs.writeFileSync(modelsFile(), "{bozuk");
  assert.equal(getLabel(tmpRepo).label, "local-only");
  fs.writeFileSync(modelsFile(), saved);
  setLabel(tmpRepo, "local-only");
});

test("worktree inherits the label; files inside the worktree cannot change it", () => {
  setLabel(tmpRepo, "local-only");
  assert.equal(repoKey(wt), repoKey(tmpRepo));
  assert.equal(getLabel(wt).label, "local-only");
  fs.mkdirSync(path.join(wt, ".ai-cockpit"), { recursive: true });
  fs.writeFileSync(path.join(wt, ".ai-cockpit/repo.json"), '{"label":"cloud-ok"}');
  const r = getLabel(wt);
  assert.equal(r.label, "local-only");
  assert.equal(r.hint, "cloud-ok");
  assert.throws(
    () => enforceLabel(wt, "claude"),
    (e) => e.status === 403
  );
});

test("non-git directory keys on its real path", () => {
  assert.equal(repoKey(plain), fs.realpathSync(plain));
});

test("cloud agents are refused in a local-only repo, not in cloud-ok", () => {
  setLabel(tmpRepo, "local-only");
  for (const p of ["claude", "codex", "cursor", "gemini"]) {
    assert.throws(
      () => enforceLabel(tmpRepo, p),
      (e) => e.status === 403 && e.code === "ELABEL"
    );
  }
  setLabel(tmpRepo, "cloud-ok");
  assert.doesNotThrow(() => enforceLabel(tmpRepo, "claude"));
});

test("setLabel rejects unknown labels", () => {
  assert.throws(
    () => setLabel(tmpRepo, "x"),
    (e) => e.status === 400
  );
});

test("unlabeled repo is enforced only when the setting is on", () => {
  assert.doesNotThrow(() => enforceLabel(freshRepo, "claude"));
  setEnforceUnlabeled(true);
  try {
    assert.throws(
      () => enforceLabel(freshRepo, "claude"),
      (e) => e.status === 403
    );
  } finally {
    setEnforceUnlabeled(false);
  }
  assert.doesNotThrow(() => enforceLabel(freshRepo, "claude"));
});
