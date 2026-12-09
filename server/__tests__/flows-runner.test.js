/**
 * @file Verifies the flow (akislar) executor and the script adapter with a fake agent layer.
 * @author Caglar Ulkuderner
 */
const { it, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccam-flows-runner-"));
process.env.CLAUDE_HOME = path.join(root, "claude");
process.env.DASHBOARD_CODEX_HOME = path.join(root, "codex");
process.env.DASHBOARD_DATA_DIR = path.join(root, "data");
process.env.DASHBOARD_DB_PATH = path.join(root, "test.db");
const { db } = require("../db");
const store = require("../lib/flows/store");
const { createRunner } = require("../lib/flows/runner");
const realAgents = require("../lib/flows/agents");
after(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

let cwd;
let n = 0;
beforeEach(() => {
  cwd = path.join(root, `repo${++n}`);
  fs.mkdirSync(path.join(cwd, ".git"), { recursive: true });
  fs.mkdirSync(path.join(cwd, ".ai-cockpit", "run"), { recursive: true });
  fs.mkdirSync(path.join(cwd, "roller"), { recursive: true });
  fs.writeFileSync(path.join(cwd, "roller", "r.md"), "ROL");
});

const agentStep = (id, extra = {}) => ({
  id,
  tur: "agent",
  rol: "roller/r.md",
  ajan: "claude",
  girdi: [],
  en_cok_tur: 2,
  zaman_asimi_dk: 1,
  ...extra,
});
const mkRun = (adimlar, extra = {}) =>
  store.createRun(db, {
    repo: cwd,
    cwd,
    task: "t",
    flow: { ad: "f", aciklama: "", adimlar, ...extra },
  });
const runDir = (f) => path.join(cwd, ".ai-cockpit", "run", f);

// script: array of per-call behaviours or a function(call) -> {exitCode, files, cost}
function fakeAgents(script = () => ({})) {
  const calls = [];
  const agents = {
    calls,
    cost: 0,
    runAgent(opts) {
      const call = { ...opts, n: calls.length };
      calls.push(call);
      const r = typeof script === "function" ? script(call) : script[call.n] || {};
      if (r.hang) return { promise: new Promise(() => {}), kill() {} };
      for (const [f, text] of Object.entries(r.files || {})) fs.writeFileSync(runDir(f), text);
      return {
        promise: Promise.resolve({ exitCode: r.exitCode ?? 0, sessionId: "sess" }),
        kill() {},
      };
    },
    runScript(opts) {
      const call = { ...opts, script: true, n: calls.length };
      calls.push(call);
      return { promise: Promise.resolve({ exitCode: 0 }), kill() {} };
    },
    sessionCostUsd: () => agents.cost,
  };
  return agents;
}
const stepsOf = (id) => store.getRun(db, id).steps.map((s) => `${s.step}#${s.round}:${s.status}`);

it("runs agent steps in order and finishes", async () => {
  const run = mkRun([agentStep("a", { cikti: "a.md" }), agentStep("b")]);
  const ag = fakeAgents([{ files: { "a.md": "x" } }, {}]);
  await createRunner({ db, requireApproval: false, agents: ag }).start(run.id);
  const got = store.getRun(db, run.id);
  assert.equal(got.status, "done");
  assert.ok(got.ended_at);
  assert.deepEqual(stepsOf(run.id), ["a#1:done", "b#1:done"]);
  assert.equal(ag.calls.length, 2);
});

it("missing output fails step", async () => {
  const run = mkRun([agentStep("a", { cikti: "a.md" })]);
  await createRunner({ db, requireApproval: false, agents: fakeAgents() }).start(run.id);
  assert.deepEqual(stepsOf(run.id), ["a#1:failed"]);
  assert.equal(store.getRun(db, run.id).status, "failed");
});

it("nonzero exit fails step", async () => {
  const run = mkRun([agentStep("a")]);
  await createRunner({ db, requireApproval: false, agents: fakeAgents([{ exitCode: 2 }]) }).start(
    run.id
  );
  assert.deepEqual(stepsOf(run.id), ["a#1:failed"]);
  assert.equal(store.getRun(db, run.id).status, "failed");
});

const REVIEW = { cikti: "inceleme.md", basarisizsa: "uygula" };
const fix = { files: { "inceleme.md": "SONUÇ: DÜZELT\nnot" } };
const ok = { files: { "inceleme.md": "SONUÇ: TAMAM\n" } };

it("DÜZELT goes back to basarisizsa then forward again", async () => {
  const run = mkRun([agentStep("uygula"), agentStep("incele", REVIEW)]);
  await createRunner({ db, requireApproval: false, agents: fakeAgents([{}, fix, {}, ok]) }).start(
    run.id
  );
  assert.deepEqual(stepsOf(run.id), [
    "uygula#1:done",
    "incele#1:done",
    "uygula#2:done",
    "incele#2:done",
  ]);
  assert.equal(store.getRun(db, run.id).status, "done");
  assert.equal(fs.readFileSync(runDir("inceleme.tur1.md"), "utf8"), fix.files["inceleme.md"]);
});

it("round limit stops at gate", async () => {
  const run = mkRun([agentStep("uygula"), agentStep("incele", { ...REVIEW, en_cok_tur: 2 })]);
  await createRunner({ db, requireApproval: false, agents: fakeAgents([{}, fix, {}, fix]) }).start(
    run.id
  );
  const got = store.getRun(db, run.id);
  assert.equal(got.status, "gate");
  assert.equal(got.current_step, "incele");
  const last = got.steps.at(-1);
  assert.equal(last.status, "gate");
  assert.equal(last.note, "Tur sınırı aşıldı");
});

it("cost cap stops at gate", async () => {
  const run = mkRun([agentStep("a"), agentStep("b")], { maliyet_tavani: 1 });
  const ag = fakeAgents();
  ag.cost = 2;
  await createRunner({ db, requireApproval: false, agents: ag }).start(run.id);
  const got = store.getRun(db, run.id);
  assert.equal(got.status, "gate");
  assert.equal(got.current_step, "b");
  assert.equal(ag.calls.length, 1);
  assert.equal(got.steps.at(-1).note, "Maliyet tavanı aşıldı");
  assert.equal(got.cost_usd, 2);
});

it("script step runs without a gate of its own", async () => {
  const run = mkRun([{ id: "s", tur: "script", komut: "npm test", zaman_asimi_dk: 1 }]);
  const ag = fakeAgents();
  await createRunner({ db, requireApproval: false, agents: ag }).start(run.id);
  assert.equal(store.getRun(db, run.id).status, "done");
  assert.equal(ag.calls.length, 1);
});

it("gate step ends the loop and onGateAnswered continues", async () => {
  const run = mkRun([
    { id: "g", tur: "gate", gosterilen: [], geri_gonderilebilir: [], mesaj: "bak" },
    agentStep("b"),
  ]);
  const ag = fakeAgents();
  const runner = createRunner({ db, requireApproval: false, agents: ag });
  await runner.start(run.id);
  assert.equal(store.getRun(db, run.id).status, "gate");
  store.setRun(db, run.id, { current_step: "b" });
  await runner.onGateAnswered(run.id);
  assert.equal(store.getRun(db, run.id).status, "done");
  assert.equal(ag.calls.length, 1);
});

it("prompt contains role, brief, inputs, gate note and output line", async () => {
  fs.writeFileSync(path.join(cwd, ".ai-cockpit", "brief.md"), "BRIEF");
  fs.writeFileSync(runDir("girdi.md"), "GIRDI");
  const run = mkRun([
    agentStep("a", { girdi: ["girdi.md"], cikti: "a.md", basarisizsa: undefined }),
  ]);
  store.setRun(db, run.id, { gate_note: "NOT" });
  const ag = fakeAgents([{ files: { "a.md": "x" } }]);
  await createRunner({ db, requireApproval: false, agents: ag }).start(run.id);
  const p = ag.calls[0].prompt;
  assert.ok(p.startsWith("ROL"));
  for (const s of [
    "## Görev\nBRIEF",
    "## Girdi: girdi.md\nGIRDI",
    "## Kapı notu\nNOT",
    "Çıktını .ai-cockpit/run/a.md dosyasına yaz.",
  ])
    assert.ok(p.includes(s), s);
  assert.ok(!p.includes("SONUÇ:"));
  assert.equal(store.getRun(db, run.id).gate_note, null);
  assert.ok(ag.calls[0].logPath.endsWith(path.join("log", "a-1.log")));
});

it("review step prompt asks for the SONUÇ line", async () => {
  const run = mkRun([agentStep("uygula"), agentStep("incele", REVIEW)]);
  const ag = fakeAgents([{}, ok]);
  await createRunner({ db, requireApproval: false, agents: ag }).start(run.id);
  assert.ok(ag.calls[1].prompt.includes('İlk satır "SONUÇ: TAMAM" ya da "SONUÇ: DÜZELT" olsun.'));
});

it("resume after restart", async () => {
  const run = mkRun([agentStep("a")]);
  const first = createRunner({ db, requireApproval: false, agents: fakeAgents([{ hang: true }]) });
  first.start(run.id);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(stepsOf(run.id), ["a#1:running"]);
  const ag = fakeAgents();
  await createRunner({ db, requireApproval: false, agents: ag }).resumeAll();
  assert.deepEqual(stepsOf(run.id), ["a#1:interrupted", "a#2:done"]);
  assert.equal(store.getRun(db, run.id).status, "done");
  assert.equal(ag.calls.length, 1);
});

it("second start while active is a no-op, stop kills and marks stopped", async () => {
  const run = mkRun([agentStep("a")]);
  const ag = fakeAgents([{ hang: true }]);
  let killed = 0;
  const orig = ag.runAgent;
  ag.runAgent = (o) => ({ ...orig(o), kill: () => killed++ });
  const runner = createRunner({ db, requireApproval: false, agents: ag });
  runner.start(run.id);
  await runner.start(run.id);
  await new Promise((r) => setImmediate(r));
  assert.equal(ag.calls.length, 1);
  runner.stop(run.id);
  assert.equal(killed, 1);
  assert.equal(store.getRun(db, run.id).status, "stopped");
  assert.deepEqual(stepsOf(run.id), ["a#1:stopped"]);
});

it("runScript runs a real command into the log file", async () => {
  const logPath = path.join(root, "log", "s.log");
  const res = await realAgents.runScript({ komut: "echo hi", cwd: root, logPath, timeoutMs: 5000 })
    .promise;
  assert.equal(res.exitCode, 0);
  assert.match(fs.readFileSync(logPath, "utf8"), /hi/);
});

it("cost cap gate row does not count toward en_cok_tur", async () => {
  const run = mkRun(
    [
      agentStep("uygula"),
      agentStep("incele", { cikti: "inceleme.md", basarisizsa: "uygula", en_cok_tur: 2 }),
    ],
    { maliyet_tavani: 1 }
  );
  store.setRun(db, run.id, { cost_cap_usd: 1 });
  const agents = fakeAgents((c) =>
    c.n === 1 ? { files: { "inceleme.md": "SONUÇ: DÜZELT\n" } } : {}
  );
  agents.cost = 2;
  const runner = createRunner({ db, requireApproval: false, agents });
  await runner.start(run.id);
  assert.equal(store.getRun(db, run.id).status, "gate");
  // the cap gate held incele before it ran: one row, zero executed rounds
  assert.equal(store.roundsOf(db, run.id, "incele"), 1);
  assert.equal(store.executedRounds(db, run.id, "incele"), 0);
});

it("an unexpected error marks the run failed instead of rejecting", async () => {
  const run = mkRun([agentStep("a", { cikti: "a.md" })]);
  fs.mkdirSync(runDir("a.md")); // a directory where the output file should be
  store.startStep(db, run.id, "a", "done");
  store.finishStep(db, store.lastStep(db, run.id, "a").id, { log_path: "x" });
  const agents = fakeAgents();
  agents.runAgent = () => {
    throw new Error("boom");
  };
  await createRunner({ db, requireApproval: false, agents }).start(run.id);
  assert.equal(store.getRun(db, run.id).status, "failed");
});

it("runScript timeout kills the whole process group", async () => {
  const logPath = path.join(root, "log", "t.log");
  const marker = path.join(root, "child-alive");
  // the grandchild would write the marker after 1.5 s if it survived the group kill
  const komut = `sh -c 'sleep 1.5; touch ${marker}' & sleep 30`;
  const res = await realAgents.runScript({ komut, cwd: root, logPath, timeoutMs: 300 }).promise;
  assert.equal(res.exitCode, 124);
  await new Promise((r) => setTimeout(r, 2000));
  assert.equal(fs.existsSync(marker), false);
});

it("a run without an approval hash does not start by default", async () => {
  const run = mkRun([agentStep("a")]);
  const agents = fakeAgents();
  await createRunner({ db, agents }).start(run.id);
  assert.equal(store.getRun(db, run.id).status, "gate");
  assert.equal(agents.calls.length, 0);
});

it("runScript closes stdin so commands that read it do not hang", async () => {
  const logPath = path.join(root, "log", "stdin.log");
  // `cat` waits for EOF on stdin; an open pipe would hold it until the timeout (exit 124)
  const res = await realAgents.runScript({ komut: "cat", cwd: root, logPath, timeoutMs: 3000 })
    .promise;
  assert.equal(res.exitCode, 0);
});

it("two steps sharing an output keep the earlier report", async () => {
  const run = mkRun([
    agentStep("incele", { cikti: "inceleme.md" }),
    agentStep("yeniden", { cikti: "inceleme.md" }),
  ]);
  const agents = fakeAgents((c) => ({ files: { "inceleme.md": `rapor ${c.n + 1}\n` } }));
  await createRunner({ db, requireApproval: false, agents }).start(run.id);
  assert.equal(fs.readFileSync(runDir("inceleme.tur1.md"), "utf8"), "rapor 1\n");
  assert.equal(fs.readFileSync(runDir("inceleme.md"), "utf8"), "rapor 2\n");
});

it("runAgent codex passes the sandbox, git dir and prompt, and returns the thread id", async () => {
  const bin = path.join(root, "bin");
  fs.mkdirSync(bin, { recursive: true });
  // Fake codex: prints its arguments one per line, then the event Codex prints first with --json.
  fs.writeFileSync(
    path.join(bin, "codex"),
    '#!/bin/sh\nfor a in "$@"; do echo "ARG:$a"; done\necho \'{"type":"thread.started","thread_id":"th-1"}\'\n',
    { mode: 0o755 }
  );
  const { main, wt: repo, own: w1 } = fakeWorktree("cx");
  const logPath = path.join(root, "log", "codex.log");
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}:${oldPath}`;
  try {
    const res = await realAgents.runAgent({
      ajan: "codex",
      model: "gpt-x",
      prompt: "---\nrol",
      cwd: repo,
      repo: path.dirname(main),
      logPath,
      timeoutMs: 5000,
    }).promise;
    assert.equal(res.exitCode, 0);
    assert.equal(res.sessionId, "th-1");
  } finally {
    process.env.PATH = oldPath;
  }
  const args = fs
    .readFileSync(logPath, "utf8")
    .split("\n")
    .filter((l) => l.startsWith("ARG:"))
    .map((l) => l.slice(4));
  assert.deepEqual(args.slice(0, 6), ["exec", "--json", "-C", repo, "-s", "workspace-write"]);
  // Commit folders only: hooks/ and config would let the agent run code outside the sandbox.
  assert.deepEqual(args.slice(6, 14), [
    "--add-dir",
    path.join(main, "objects"),
    "--add-dir",
    path.join(main, "refs"),
    "--add-dir",
    path.join(main, "logs"),
    "--add-dir",
    w1,
  ]);
  assert.ok(!args.some((a) => a.includes("hooks")));
  assert.deepEqual(args.slice(14, 16), ["-m", "gpt-x"]);
  // "--" keeps a role file's leading "---" from parsing as an option.
  assert.equal(args[16], "--");
  assert.equal(args[17], "---");
});

it("gitWriteDirs refuses a .git file that points outside the trusted repo's worktrees", () => {
  const { main, wt } = fakeWorktree("bad");
  const fake = path.join(path.dirname(wt), "elsewhere");
  fs.mkdirSync(fake);
  fs.writeFileSync(path.join(fake, "gitdir"), path.join(wt, ".git"));
  fs.writeFileSync(path.join(wt, ".git"), `gitdir: ${fake}\n`);
  assert.deepEqual(realAgents.gitWriteDirs(wt, path.dirname(main)), []);
});

it("gitWriteDirs refuses a symlinked worktree dir and another worktree's dir", () => {
  const { main, wt, own } = fakeWorktree("sym");
  const repo = path.dirname(main);
  // The worktree's own dir swapped for a link to hooks/.
  const link = path.join(main, "worktrees", "w2");
  fs.symlinkSync(path.join(main, "hooks"), link);
  fs.writeFileSync(path.join(wt, ".git"), `gitdir: ${link}\n`);
  assert.deepEqual(realAgents.gitWriteDirs(wt, repo), []);
  // A sibling worktree whose gitdir does not point back at this checkout.
  const other = path.join(main, "worktrees", "w3");
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, "gitdir"), "/somewhere/else/.git");
  fs.writeFileSync(path.join(wt, ".git"), `gitdir: ${other}\n`);
  assert.deepEqual(realAgents.gitWriteDirs(wt, repo), []);
  fs.writeFileSync(path.join(wt, ".git"), `gitdir: ${own}\n`);
  assert.equal(realAgents.gitWriteDirs(wt, repo).length, 4);
});

it("gitWriteDirs skips a symlinked objects folder", () => {
  const { main, wt } = fakeWorktree("objlink");
  fs.rmSync(path.join(main, "objects"), { recursive: true });
  fs.symlinkSync(path.join(main, "hooks"), path.join(main, "objects"));
  const dirs = realAgents.gitWriteDirs(wt, path.dirname(main));
  assert.ok(!dirs.some((d) => d.endsWith("objects") || d.endsWith("hooks")));
});

// Main repo <name>main/.git with a linked worktree <name>wt; paths are realpaths (tmpdir is a symlink on macOS).
function fakeWorktree(name) {
  const base = fs.realpathSync(root);
  const main = path.join(base, `${name}main`, ".git");
  const wt = path.join(base, `${name}wt`);
  const own = path.join(main, "worktrees", "w1");
  fs.mkdirSync(own, { recursive: true });
  fs.mkdirSync(wt, { recursive: true });
  for (const d of ["objects", "refs", "logs", "hooks"]) fs.mkdirSync(path.join(main, d));
  fs.writeFileSync(path.join(own, "gitdir"), path.join(wt, ".git"));
  fs.writeFileSync(path.join(wt, ".git"), `gitdir: ${own}\n`);
  return { main, wt, own };
}

it("a codex step that rewrites commondir or .git fails and both are put back", async () => {
  const { main, wt, own } = fakeWorktree("tamper");
  const bin = path.join(root, "bin-tamper");
  fs.mkdirSync(bin, { recursive: true });
  // Fake codex that redirects git to a folder it controls.
  fs.writeFileSync(
    path.join(bin, "codex"),
    `#!/bin/sh\necho /evil > "${path.join(own, "commondir")}"\necho "gitdir: /evil" > "${path.join(wt, ".git")}"\necho "[core] hooksPath=/evil" > "${path.join(own, "config.worktree")}"\n`,
    { mode: 0o755 }
  );
  fs.writeFileSync(path.join(own, "commondir"), "../..\n");
  const gitBefore = fs.readFileSync(path.join(wt, ".git"), "utf8");
  const logPath = path.join(root, "log", "tamper.log");
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}:${oldPath}`;
  let res;
  try {
    res = await realAgents.runAgent({
      ajan: "codex",
      prompt: "x",
      cwd: wt,
      repo: path.dirname(main),
      logPath,
      timeoutMs: 5000,
    }).promise;
  } finally {
    process.env.PATH = oldPath;
  }
  assert.equal(res.exitCode, 1);
  assert.equal(fs.readFileSync(path.join(own, "commondir"), "utf8"), "../..\n");
  assert.equal(fs.readFileSync(path.join(wt, ".git"), "utf8"), gitBefore);
  assert.ok(!fs.existsSync(path.join(own, "config.worktree")));
  assert.match(fs.readFileSync(logPath, "utf8"), /geri alındı/);
});

it("gitWriteDirs refuses a symlinked .git", () => {
  const { main, wt, own } = fakeWorktree("dotlink");
  fs.rmSync(path.join(wt, ".git"));
  const f = path.join(path.dirname(wt), "dotgit-target");
  fs.writeFileSync(f, `gitdir: ${own}\n`);
  fs.symlinkSync(f, path.join(wt, ".git"));
  assert.deepEqual(realAgents.gitWriteDirs(wt, path.dirname(main)), []);
});

it("restore handles a guarded file swapped for a folder and still restores the others", () => {
  const { wt, own } = fakeWorktree("dirswap");
  fs.writeFileSync(path.join(own, "commondir"), "../..\n");
  const files = realAgents.guardFiles(wt, [own], path.dirname(own));
  const before = realAgents.snapshot(files);
  fs.rmSync(path.join(wt, ".git"));
  fs.mkdirSync(path.join(wt, ".git", "hooks"), { recursive: true });
  fs.writeFileSync(path.join(own, "commondir"), "/evil\n");
  const changed = realAgents.restore(before);
  assert.equal(changed.length, 2);
  assert.match(fs.readFileSync(path.join(wt, ".git"), "utf8"), /^gitdir:/);
  assert.equal(fs.readFileSync(path.join(own, "commondir"), "utf8"), "../..\n");
});

it("a step log path planted as a symlink is not followed", () => {
  const target = path.join(root, "victim.txt");
  fs.writeFileSync(target, "keep");
  const logPath = path.join(root, "log", "planted.log");
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  fs.symlinkSync(target, logPath);
  // Throws before spawning (ELOOP); the runner's try/catch turns it into a failed step.
  assert.throws(
    () => realAgents.runScript({ komut: "echo overwrite", cwd: root, logPath, timeoutMs: 5000 }),
    /ELOOP/
  );
  assert.equal(fs.readFileSync(target, "utf8"), "keep");
});

it("a codex step in a main checkout never touches its .git folder", async () => {
  const repo = path.join(fs.realpathSync(root), "maincheckout");
  fs.mkdirSync(path.join(repo, ".git", "objects"), { recursive: true });
  fs.writeFileSync(path.join(repo, ".git", "HEAD"), "ref: refs/heads/main\n");
  assert.deepEqual(realAgents.guardFiles(repo, realAgents.gitWriteDirs(repo, repo), repo), []);
  const bin = path.join(root, "bin-main");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, "codex"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const oldPath = process.env.PATH;
  process.env.PATH = `${bin}:${oldPath}`;
  let res;
  try {
    res = await realAgents.runAgent({
      ajan: "codex",
      prompt: "x",
      cwd: repo,
      repo,
      logPath: path.join(root, "log", "main.log"),
      timeoutMs: 5000,
    }).promise;
  } finally {
    process.env.PATH = oldPath;
  }
  assert.equal(res.exitCode, 0);
  assert.equal(fs.readFileSync(path.join(repo, ".git", "HEAD"), "utf8"), "ref: refs/heads/main\n");
});

it("restore skips a path that was not a regular file before the step", () => {
  const dir = path.join(root, "odd-before");
  fs.mkdirSync(path.join(dir, "inner"), { recursive: true });
  const before = realAgents.snapshot([dir]);
  assert.deepEqual(realAgents.restore(before), []);
  assert.ok(fs.existsSync(path.join(dir, "inner")));
});

it("a worktree whose git dir fails the check still has its .git file guarded", () => {
  const { main, wt } = fakeWorktree("unchecked");
  fs.writeFileSync(path.join(wt, ".git"), "gitdir: /not/the/repo\n");
  const repo = path.dirname(main);
  assert.deepEqual(realAgents.gitWriteDirs(wt, repo), []);
  assert.deepEqual(realAgents.guardFiles(wt, [], repo), [path.join(wt, ".git")]);
});

it("tags agent steps with the run's Headroom project and reports the run end", async () => {
  const run = mkRun([agentStep("a")]);
  const ag = fakeAgents();
  const ended = [];
  await createRunner({
    db,
    requireApproval: false,
    agents: ag,
    onRunEnd: (id, status) => ended.push([id, status]),
  }).start(run.id);
  assert.equal(ag.calls[0].headroomProject, `akis-${run.id}`);
  assert.deepEqual(ended, [[run.id, "done"]]);
});
