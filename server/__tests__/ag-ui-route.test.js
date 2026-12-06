/**
 * @file Tests for K5 AG-UI intake: POST /api/hooks/ag-ui/events opens interrupts from RUN_FINISHED,
 *   closes them from RUN_STARTED input.resume, is idempotent, validates the body, honours the hook
 *   token, and shows the interrupts on /api/decisions as agent "ag-ui".
 * @author Caglar Ulkuderner
 */
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccam-ag-ui-route-"));
process.env.CLAUDE_HOME = path.join(root, "claude");
process.env.DASHBOARD_CODEX_HOME = path.join(root, "codex");
process.env.DASHBOARD_DATA_DIR = path.join(root, "data");
process.env.DASHBOARD_DB_PATH = path.join(root, "test.db");
process.env.DASHBOARD_REMOTE_SYNC_MS = "0";
const { createApp, startServer } = require("../index");
const { db } = require("../db");

const proj = path.join(root, "proj");
fs.mkdirSync(path.join(proj, ".git"), { recursive: true });
const repo = proj; // projects are compared as workRepo spells them, not realpaths
let server, base;
before(async () => {
  server = await startServer(createApp(), 0);
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(async () => {
  server.close();
  server.closeAllConnections();
  await once(server, "close");
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});
beforeEach(() => db.prepare("DELETE FROM ag_ui_interrupts").run());

const post = (body, headers = {}) =>
  fetch(`${base}/hooks/ag-ui/events`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
const finished = (interrupts, ts = 1_765_000_000_000) => ({
  type: "RUN_FINISHED",
  threadId: "t1",
  runId: "r1",
  timestamp: ts,
  outcome: { type: "interrupt", interrupts },
});
const started = (resume) => ({
  type: "RUN_STARTED",
  threadId: "t1",
  runId: "r2",
  input: { resume },
});
const decisions = async () =>
  (
    await (await fetch(`${base}/decisions?project=${encodeURIComponent(repo)}`)).json()
  ).decisions.filter((d) => d.agent === "ag-ui");
const ASK = {
  id: "i1",
  reason: "input_required",
  message: "Hangi veritabanı?",
  responseSchema: { type: "string", enum: ["sqlite", "postgres"] },
};

test("interrupt opens a pending decision with options from the schema", async () => {
  const res = await post({ cwd: proj, events: [finished([ASK])] });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { opened: 1, closed: 0 });
  const [d] = await decisions();
  assert.equal(d.status, "pending");
  assert.equal(d.message, "Hangi veritabanı?");
  assert.equal(d.project, repo);
  assert.deepEqual(
    d.options.map((o) => o.label),
    ["sqlite", "postgres"]
  );
  assert.equal(d.sessionId, "");
});

test("resume resolves with the payload; a replayed batch changes nothing", async () => {
  await post({ cwd: proj, events: [finished([ASK])] });
  const batch = {
    cwd: proj,
    events: [started([{ interruptId: "i1", status: "resolved", payload: "postgres" }])],
  };
  assert.deepEqual(await (await post(batch)).json(), { opened: 0, closed: 1 });
  // A second resume, even a different one, cannot rewrite the recorded answer.
  await post({ cwd: proj, events: [started([{ interruptId: "i1", status: "cancelled" }])] });
  await post({ cwd: proj, events: [finished([ASK])] });
  const [d] = await decisions();
  assert.equal(d.status, "resolved");
  assert.deepEqual(d.selected, ["postgres"]);
  assert.equal(d.payload.answer, "postgres");
});

test("cancelled resume and expired interrupts read as cancelled", async () => {
  await post({
    cwd: proj,
    events: [
      finished([
        { id: "a", reason: "confirmation", message: "Sil?" },
        { id: "b", reason: "confirmation", message: "Eski", expiresAt: "2000-01-01T00:00:00Z" },
      ]),
      started([{ interruptId: "a", status: "cancelled" }]),
    ],
  });
  const ds = await decisions();
  assert.deepEqual(
    ds.map((d) => d.status),
    ["cancelled", "cancelled"]
  );
});

test("malformed bodies are rejected with 400", async () => {
  assert.equal((await post({ cwd: proj })).status, 400);
  assert.equal((await post({ events: Array(501).fill({}) })).status, 400);
  // Junk events are skipped, not fatal.
  const res = await post({ events: [null, 1, { type: "RUN_FINISHED" }, finished([{ id: "x" }])] });
  assert.deepEqual(await res.json(), { opened: 0, closed: 0 });
});

test("an oversized schema is dropped instead of stored cut", async () => {
  const big = { type: "string", enum: Array.from({ length: 3000 }, (_, i) => `secenek-${i}`) };
  await post({ cwd: proj, events: [finished([{ ...ASK, responseSchema: big }])] });
  const [d] = await decisions();
  assert.equal(d.options, undefined);
});

test("with a hook token set, the intake requires it", async () => {
  process.env.DASHBOARD_HOOK_TOKEN = "hooksecret-0123456789abcdef";
  try {
    assert.equal((await post({ events: [] })).status, 401);
    const ok = await post({ events: [] }, { authorization: "Bearer hooksecret-0123456789abcdef" });
    assert.equal(ok.status, 200);
  } finally {
    delete process.env.DASHBOARD_HOOK_TOKEN;
  }
});
