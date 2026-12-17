/**
 * @file Tests for the `loop` alert rule type: config validation and the
 * per-session terminal loop detector fed from hook events.
 * @author Caglar Ulkuderner
 */

const { describe, it, before, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const os = require("os");

process.env.DASHBOARD_SKIP_HOOK_INSTALL = "1";
process.env.DASHBOARD_DB_PATH = path.join(
  os.tmpdir(),
  `alerts-loop-${Date.now()}-${process.pid}.db`
);
process.env.AI_COCKPIT_HOME = require("fs").mkdtempSync(
  path.join(os.tmpdir(), "alerts-loop-home-")
);

const { db, stmts } = require("../db");
const alerts = require("../lib/alerts");
const routing = require("../lib/routing");

const SID = "loop-sess-1";
let n = 0;

function addRule(criteria) {
  const cfg = criteria ? { criteria } : {};
  stmts.insertAlertRule.run(`r${++n}`, `loop rule ${n}`, "loop", JSON.stringify(cfg), 1, 0);
  alerts.invalidateRuleCache();
}
const pre = (input, sid = SID) => ({
  session_id: sid,
  event_type: "PreToolUse",
  tool_name: "Bash",
  tool_input: input,
  cwd: "/tmp/demo-repo",
});
const count = () =>
  db.prepare("SELECT COUNT(*) c FROM alert_events WHERE rule_type='loop'").get().c;
const last = () =>
  JSON.parse(
    db.prepare("SELECT details FROM alert_events WHERE rule_type='loop' ORDER BY id DESC").get()
      .details
  );

describe("loop alert rule", () => {
  beforeEach(() => {
    db.prepare("DELETE FROM alert_events").run();
    db.prepare("DELETE FROM alert_rules").run();
    alerts.invalidateRuleCache();
    alerts._resetLoopDetectors();
  });

  it("validates criteria subset, rejects empty/unknown", () => {
    assert.deepEqual(alerts.validateRuleConfig("loop", {}).config.criteria, [
      "repeat",
      "error",
      "idle",
    ]);
    assert.deepEqual(alerts.validateRuleConfig("loop", { criteria: ["error"] }).config.criteria, [
      "error",
    ]);
    assert.equal(alerts.validateRuleConfig("loop", { criteria: [] }).ok, false);
    assert.equal(alerts.validateRuleConfig("loop", { criteria: ["bogus"] }).ok, false);
    assert.equal(alerts.validateRuleConfig("loop", { criteria: "repeat" }).ok, false);
  });

  it("3 identical PreToolUse Bash events fire one alert with reason repeat", async () => {
    routing.localStatus = async () => ({ local_model: null, available: false });
    await alerts._refreshLocalStatus();
    addRule();
    for (let i = 0; i < 3; i++)
      alerts.evaluateEvent(pre({ command: "ls" }), pre({ command: "ls" }));
    assert.equal(count(), 1);
    const d = last();
    assert.equal(d.reason, "repeat");
    assert.equal(d.cwd, "/tmp/demo-repo");
  });

  it("criteria ['error'] ignores repeats", () => {
    addRule(["error"]);
    for (let i = 0; i < 4; i++)
      alerts.evaluateEvent(pre({ command: "ls" }), pre({ command: "ls" }));
    assert.equal(count(), 0);
  });

  it("repeated errors fire with reason error", () => {
    addRule(["error"]);
    const post = {
      session_id: SID,
      event_type: "PostToolUse",
      tool_name: "Bash",
    };
    const data = { tool_response: { is_error: true, error: "boom" }, cwd: "/tmp/demo-repo" };
    for (let i = 0; i < 3; i++) alerts.evaluateEvent(post, data);
    assert.equal(count(), 1);
    assert.equal(last().reason, "error");
  });

  it("PostToolUseFailure counts as an error", () => {
    addRule(["error"]);
    const ev = { session_id: SID, event_type: "PostToolUseFailure", tool_name: "Bash" };
    for (let i = 0; i < 3; i++) alerts.evaluateEvent(ev, { error: "exit 1" });
    assert.equal(count(), 1);
    assert.equal(last().reason, "error");
  });

  it("run_link set only when local model available", async () => {
    routing.localStatus = async () => ({ local_model: "m", available: true });
    await alerts._refreshLocalStatus();
    addRule();
    for (let i = 0; i < 3; i++)
      alerts.evaluateEvent(pre({ command: "ls" }), pre({ command: "ls" }));
    assert.equal(last().run_link, "/run?cwd=%2Ftmp%2Fdemo-repo&model=auto");
  });

  it("run_link null when no local model", async () => {
    routing.localStatus = async () => ({ local_model: null, available: false });
    await alerts._refreshLocalStatus();
    addRule();
    for (let i = 0; i < 3; i++)
      alerts.evaluateEvent(pre({ command: "ls" }), pre({ command: "ls" }));
    assert.equal(last().run_link, null);
  });

  it("no detector kept without an enabled loop rule", () => {
    for (let i = 0; i < 3; i++)
      alerts.evaluateEvent(pre({ command: "ls" }), pre({ command: "ls" }));
    assert.equal(alerts._loopDetectorCount(), 0);
  });

  it("malformed event never throws", () => {
    addRule();
    for (const [e, d] of [
      [null, null],
      [{ session_id: SID }, undefined],
      [{ session_id: SID, event_type: "PreToolUse", tool_name: "Bash" }, "x"],
      [{ session_id: SID, event_type: "PostToolUse", tool_name: 5 }, { tool_response: 7 }],
    ]) {
      assert.doesNotThrow(() => alerts.evaluateEvent(e, d));
    }
  });

  it("hook events of a cockpit run session produce no terminal loop alert", () => {
    db.prepare(
      "INSERT OR REPLACE INTO dashboard_runs (id, session_id, mode, cwd, status) VALUES ('cr-1','cockpit-sess','headless','/tmp','running')"
    ).run();
    addRule();
    const e = pre({ command: "ls" }, "cockpit-sess");
    for (let i = 0; i < 4; i++) alerts.evaluateEvent(e, e);
    assert.equal(count(), 0);
  });

  it("parallel subagents keep separate repeat windows", () => {
    addRule();
    const ev = (agent) => ({ ...pre({ command: "ls" }, "sub-sess"), agent_id: agent });
    // 2 + 2 identical calls across two agents: neither window reaches 3.
    for (const a of ["a1", "a2", "a1", "a2"]) alerts.evaluateEvent(ev(a), ev(a));
    assert.equal(count(), 0);
  });

  it("fireLoop stores the run's session id so scoped users can see it", () => {
    db.prepare(
      "INSERT OR REPLACE INTO dashboard_runs (id, session_id, mode, cwd, status) VALUES ('cr-2','owner-sess','headless','/tmp','running')"
    ).run();
    addRule();
    const [a] = alerts.fireLoop({
      reason: "repeat",
      link: "claude:x",
      runId: "cr-2",
      rootRunId: "cr-2",
    });
    assert.equal(a.session_id, "owner-sess");
    assert.equal(a.agent_id, "cr-2");
  });
});
