/**
 * @file Tests for K6: a cockpit run's MCP permission tool sends AskUserQuestion to the cockpit, the user
 *   answers it over /api/run, and the tool hands Claude the answers; other tools are denied; bad keys,
 *   bad answers and ended runs are refused; open questions show on /api/decisions as answerable rows.
 * @author Caglar Ulkuderner
 */
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const { spawn } = require("node:child_process");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccam-run-questions-"));
process.env.CLAUDE_HOME = path.join(root, "claude");
process.env.DASHBOARD_CODEX_HOME = path.join(root, "codex");
process.env.DASHBOARD_DATA_DIR = path.join(root, "data");
process.env.DASHBOARD_DB_PATH = path.join(root, "test.db");
process.env.DASHBOARD_REMOTE_SYNC_MS = "0";
const { createApp, startServer } = require("../index");
const { db } = require("../db");
const store = require("../lib/run-questions");
const { writeAskConfig } = require("../lib/run-spawner");

const proj = path.join(root, "proj");
fs.mkdirSync(path.join(proj, ".git"), { recursive: true });
const SCRIPT = path.join(__dirname, "..", "mcp", "permission.js");
const Q = {
  question: "Hangi veritabanı?",
  header: "DB",
  multiSelect: false,
  options: [{ label: "sqlite" }, { label: "postgres" }],
};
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
beforeEach(() => store.__reset());

const answer = (runId, qid, body) =>
  fetch(`${base}/run/${runId}/questions/${qid}/answer`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/** Runs the MCP tool as Claude would and returns a function that sends one request and awaits its reply. */
function mcp(runId, extraEnv = {}) {
  const child = spawn(process.execPath, [SCRIPT], {
    env: {
      ...process.env,
      COCKPIT_URL: base.replace(/\/api$/, ""),
      COCKPIT_RUN_ID: runId,
      COCKPIT_RUN_KEY: store.issueKey(runId),
      ...extraEnv,
    },
    stdio: ["pipe", "pipe", "inherit"],
  });
  let buf = "";
  const waiting = new Map();
  child.stdout.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const m = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      waiting.get(m.id)?.(m);
    }
  });
  let n = 0;
  const call = (method, params) =>
    new Promise((resolve) => {
      const id = ++n;
      waiting.set(id, resolve);
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  call.stop = () => {
    child.stdin.end();
    child.kill();
  };
  return call;
}
const verdict = (m) => JSON.parse(m.result.content[0].text);
async function openQid(runId) {
  for (let i = 0; i < 100; i++) {
    const { questions } = await (await fetch(`${base}/run/${runId}/questions`)).json();
    if (questions.length) return questions[0].qid;
    await new Promise((ok) => setTimeout(ok, 20));
  }
  throw new Error("question never registered");
}

test("AskUserQuestion waits for the cockpit answer and returns it keyed by question text", async () => {
  const call = mcp("run-a");
  try {
    assert.equal(
      (await call("initialize", { protocolVersion: "2025-06-18" })).result.serverInfo.name,
      "cockpit"
    );
    assert.equal((await call("tools/list", {})).result.tools[0].name, "ask");
    const pending = call("tools/call", {
      name: "ask",
      arguments: { tool_name: "AskUserQuestion", input: { questions: [Q] }, tool_use_id: "tu1" },
    });
    const qid = await openQid("run-a");
    assert.equal((await answer("run-a", qid, { index: 0, selected: ["postgres"] })).status, 200);
    const v = verdict(await pending);
    assert.equal(v.behavior, "allow");
    assert.deepEqual(v.updatedInput.answers, { "Hangi veritabanı?": "postgres" });
    assert.deepEqual(v.updatedInput.questions, [Q]);
  } finally {
    call.stop();
  }
});

test("other tools are denied without asking", async () => {
  const call = mcp("run-b");
  try {
    const v = verdict(
      await call("tools/call", { name: "ask", arguments: { tool_name: "Bash", input: {} } })
    );
    assert.equal(v.behavior, "deny");
    assert.deepEqual(store.forRun("run-b"), []);
  } finally {
    call.stop();
  }
});

test("an ended run cancels its open question and the tool denies", async () => {
  const call = mcp("run-c");
  try {
    const pending = call("tools/call", {
      name: "ask",
      arguments: { tool_name: "AskUserQuestion", input: { questions: [Q] }, tool_use_id: "tu2" },
    });
    const qid = await openQid("run-c");
    store.closeRun("run-c");
    assert.equal(verdict(await pending).behavior, "deny");
    assert.equal((await answer("run-c", qid, { index: 0, selected: ["sqlite"] })).status, 409);
  } finally {
    call.stop();
  }
});

test("the hook endpoints refuse a wrong run key", async () => {
  store.issueKey("run-d");
  const res = await fetch(`${base}/hooks/run-questions/run-d`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-cockpit-run-key": "nope" },
    body: JSON.stringify({ questions: [Q] }),
  });
  assert.equal(res.status, 401);
});

test("answers must name the options; multi-select joins labels and own text", async () => {
  const multi = {
    ...Q,
    question: "Hangi dosyalar?",
    multiSelect: true,
    options: [{ label: "a" }, { label: "b" }],
  };
  const e = store.register("run-e", { toolUseId: "tu3", questions: [Q, multi], cwd: proj });
  assert.equal((await answer("run-e", e.qid, { index: 0, selected: ["mysql"] })).status, 400);
  assert.equal(
    (await answer("run-e", e.qid, { index: 0, selected: ["sqlite", "postgres"] })).status,
    400
  );
  assert.equal((await answer("run-e", e.qid, { index: 0, selected: [] })).status, 400);
  assert.equal((await answer("run-e", e.qid, { index: 5, selected: ["sqlite"] })).status, 400);
  assert.equal((await answer("other-run", e.qid, { index: 0, selected: ["sqlite"] })).status, 404);
  assert.equal((await answer("run-e", e.qid, { index: 0, other: "x".repeat(5000) })).status, 400);
  await answer("run-e", e.qid, { index: 0, other: "duckdb" });
  assert.equal(e.status, "pending"); // one question still open
  await answer("run-e", e.qid, { index: 1, selected: ["a", "b"], other: "c" });
  assert.equal(e.status, "resolved");
  assert.deepEqual(store.answersFor(e), {
    "Hangi veritabanı?": "duckdb",
    "Hangi dosyalar?": "a, b, c",
  });
});

test("open run questions show on /api/decisions as answerable rows", async () => {
  const e = store.register("run-f", {
    toolUseId: "tu4",
    questions: [Q],
    sessionId: "sess-1",
    cwd: proj,
  });
  const { decisions } = await (
    await fetch(`${base}/decisions?project=${encodeURIComponent(proj)}`)
  ).json();
  const d = decisions.find((x) => x.id === "sess-1:tu4:0");
  assert.equal(d.status, "pending");
  assert.deepEqual(d.metadata, { kind: "run-question", runId: "run-f", qid: e.qid, index: 0 });
  assert.deepEqual(
    d.options.map((o) => o.label),
    ["sqlite", "postgres"]
  );
});

test("the per-run MCP config is private and carries the run key, not in argv", () => {
  const ask = writeAskConfig("run-g");
  try {
    assert.equal(fs.statSync(ask.file).mode & 0o777, 0o600);
    assert.equal(fs.statSync(ask.dir).mode & 0o777, 0o700);
    const cfg = JSON.parse(fs.readFileSync(ask.file, "utf8")).mcpServers.cockpit;
    assert.equal(cfg.args[0], SCRIPT);
    assert.equal(cfg.env.COCKPIT_RUN_ID, "run-g");
    assert.ok(store.checkKey("run-g", cfg.env.COCKPIT_RUN_KEY));
  } finally {
    fs.rmSync(ask.dir, { recursive: true, force: true });
  }
});
