/**
 * @file Tests that ccr request log summaries are read read-only and never expose bodies.
 * @author Caglar Ulkuderner
 */

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Database = require("../compat-sqlite");
const { readRequestLogs } = require("../lib/ccr");

let root, prev, logFile;
before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "ccr-logs-"));
  prev = process.env.CCR_HOME;
  process.env.CCR_HOME = root;
  logFile = path.join(root, "app-data", "request-logs.sqlite");
});
after(() => {
  if (prev === undefined) delete process.env.CCR_HOME;
  else process.env.CCR_HOME = prev;
  fs.rmSync(root, { recursive: true, force: true });
});

function makeDb(sql) {
  fs.rmSync(path.join(root, "app-data"), { recursive: true, force: true });
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const db = new Database(logFile);
  db.exec(sql);
  db.close();
}
const sha = () => crypto.createHash("sha256").update(fs.readFileSync(logFile)).digest("hex");

test("no file gives an empty list with a note", () => {
  assert.deepEqual(readRequestLogs(), { items: [], note: "no-log-file" });
});

test("returns summary fields only, never bodies", () => {
  makeDb(`CREATE TABLE request_logs (request_time TEXT, resolved_provider TEXT, resolved_model TEXT,
    status_code INTEGER, duration_ms INTEGER, input_tokens INTEGER, output_tokens INTEGER, cost_usd REAL,
    request_body TEXT, response_body TEXT, error TEXT);
    INSERT INTO request_logs VALUES ('2026-12-06T10:00:00Z','ollama','qwen3:8b',200,350,120,40,0,
    'gizli istek gövdesi','gizli yanıt gövdesi','gizli hata');
    INSERT INTO request_logs VALUES ('2026-12-06T11:00:00Z','ollama','qwen3:8b',500,10,1,0,0,'x','y','z');`);
  const r = readRequestLogs({ limit: 10 });
  assert.equal(r.note, null);
  assert.equal(r.items.length, 2);
  assert.equal(r.items[0].at, "2026-12-06T11:00:00Z");
  assert.deepEqual(r.items[1], {
    at: "2026-12-06T10:00:00Z",
    provider: "ollama",
    model: "qwen3:8b",
    status: 200,
    duration_ms: 350,
    input_tokens: 120,
    output_tokens: 40,
    cost_usd: 0,
  });
  assert.ok(!JSON.stringify(r).includes("gizli"));
  assert.equal(readRequestLogs({ limit: 1 }).items.length, 1);
});

test("never writes: file bytes unchanged after read", () => {
  const before = sha();
  readRequestLogs();
  assert.equal(sha(), before);
});

test("unknown schema and unreadable file give empty items with a note", () => {
  makeDb("CREATE TABLE other (a TEXT, b TEXT)");
  assert.deepEqual(readRequestLogs(), { items: [], note: "unknown-schema" });
  fs.writeFileSync(logFile, "bu bir sqlite dosyası değil, bozuk içerik ".repeat(10));
  assert.deepEqual(readRequestLogs(), { items: [], note: "unreadable" });
});
