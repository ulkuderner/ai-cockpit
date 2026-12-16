/**
 * @file Verifies an alert_rules table created before the `loop` rule type
 * existed is rebuilt on startup, keeping its rows.
 * @author Caglar Ulkuderner
 */

const { it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const os = require("os");
const fs = require("fs");
const Database = require("better-sqlite3");

const file = path.join(os.tmpdir(), `alerts-mig-${Date.now()}-${process.pid}.db`);
const old = new Database(file);
old.exec(`CREATE TABLE alert_rules (
  id TEXT PRIMARY KEY, name TEXT NOT NULL,
  rule_type TEXT NOT NULL CHECK(rule_type IN ('event_pattern','inactivity','status_duration','token_threshold')),
  config TEXT NOT NULL DEFAULT '{}', enabled INTEGER NOT NULL DEFAULT 1,
  cooldown_seconds INTEGER NOT NULL DEFAULT 300,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
  INSERT INTO alert_rules(id,name,rule_type) VALUES('a','old','inactivity');`);
old.close();
process.env.DASHBOARD_SKIP_HOOK_INSTALL = "1";
process.env.DASHBOARD_DB_PATH = file;

it("old alert_rules table accepts loop rules and keeps rows", () => {
  const { db } = require("../db");
  db.prepare("INSERT INTO alert_rules(id,name,rule_type) VALUES('b','n','loop')").run();
  const rows = db.prepare("SELECT id, rule_type FROM alert_rules ORDER BY id").all();
  assert.deepEqual(rows, [
    { id: "a", rule_type: "inactivity" },
    { id: "b", rule_type: "loop" },
  ]);
  fs.rmSync(file, { force: true });
});
