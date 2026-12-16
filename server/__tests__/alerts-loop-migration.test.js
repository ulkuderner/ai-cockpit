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
  INSERT INTO alert_rules(id,name,rule_type) VALUES('a','old','inactivity');
  CREATE TABLE alert_events (id INTEGER PRIMARY KEY AUTOINCREMENT, rule_id TEXT NOT NULL, rule_name TEXT NOT NULL, rule_type TEXT NOT NULL, session_id TEXT, agent_id TEXT, message TEXT NOT NULL, details TEXT, triggered_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), acknowledged_at TEXT, FOREIGN KEY (rule_id) REFERENCES alert_rules(id) ON DELETE CASCADE);
  INSERT INTO alert_events(rule_id,rule_name,rule_type,message) VALUES('a','old','inactivity','m');`);
old.close();
process.env.DASHBOARD_SKIP_HOOK_INSTALL = "1";
process.env.AI_COCKPIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "alerts-mig-home-"));
process.env.DASHBOARD_DB_PATH = file;

it("old alert_rules table accepts loop rules and keeps rows", () => {
  const { db } = require("../db");
  db.prepare("INSERT INTO alert_rules(id,name,rule_type) VALUES('b','n','loop')").run();
  const rows = db.prepare("SELECT id, rule_type FROM alert_rules ORDER BY id").all();
  assert.deepEqual(rows, [
    { id: "a", rule_type: "inactivity" },
    { id: "b", rule_type: "loop" },
  ]);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM alert_events").get().c, 1);
  db.prepare("DELETE FROM alert_rules WHERE id='a'").run();
  assert.equal(db.prepare("SELECT COUNT(*) c FROM alert_events").get().c, 0);
  db.close();
  for (const f of [file, `${file}-wal`, `${file}-shm`]) fs.rmSync(f, { force: true });
});
