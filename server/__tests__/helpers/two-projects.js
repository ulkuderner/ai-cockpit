/**
 * @file Fixture: an admin, a member limited to project P1, and three sessions
 * (one in P1, one in P2, one without a project_key), each with an agent, an event and usage.
 * Also cockpit runs (dashboard_runs) and flow runs: in P1 one of the member's and one of the admin's,
 * in P2 one of the admin's.
 */

const P1 = "github.com/acme/p1";
const P2 = "github.com/acme/p2";

function seedTwoProjects(db) {
  const users = require("../../lib/users");
  const admin = users.createUser({ email: "admin@profelis.com.tr", role: "admin" });
  const member = users.createUser({
    email: "member@profelis.com.tr",
    role: "member",
    allProjects: false,
  });
  users.setProjectAccess(member.id, [P1]);

  const add = (id, projectKey, ownerId, tokens) => {
    db.prepare(
      `INSERT INTO sessions (id, name, status, cwd, model, started_at, updated_at, project_key, owner_user_id)
       VALUES (?, ?, 'completed', '/tmp/x', 'claude-sonnet-4-5', datetime('now'), datetime('now'), ?, ?)`
    ).run(id, id, projectKey, ownerId);
    db.prepare(
      "INSERT INTO agents (id, session_id, name, type, status) VALUES (?, ?, ?, 'main', 'completed')"
    ).run(`${id}-agent`, id, `${id}-agent`);
    db.prepare(
      "INSERT INTO events (session_id, agent_id, event_type, summary) VALUES (?, ?, 'Stop', ?)"
    ).run(id, `${id}-agent`, `${id}-event`);
    db.prepare(
      "INSERT INTO token_usage (session_id, model, input_tokens, output_tokens) VALUES (?, 'claude-sonnet-4-5', ?, ?)"
    ).run(id, tokens, tokens);
  };
  add("p1-session", P1, member.id, 1000);
  add("p2-session", P2, admin.id, 5000000);
  add("null-session", null, admin.id, 70000);

  const run = (id, key, owner) =>
    db
      .prepare(
        `INSERT INTO dashboard_runs (id, mode, cwd, status, project_key, owner_user_id)
       VALUES (?, 'headless', '/tmp/x', 'completed', ?, ?)`
      )
      .run(id, key, owner);
  run("p1-run", P1, member.id);
  run("p1-run-other", P1, admin.id);
  run("p2-run", P2, admin.id);
  const flow = (id, key, owner) =>
    db
      .prepare(
        `INSERT INTO flow_runs (id, repo, cwd, flow, flow_json, status, project_key, owner_user_id)
       VALUES (?, '/tmp/x', '/tmp/x', 'demo', ?, 'done', ?, ?)`
      )
      .run(id, JSON.stringify({ ad: "demo", adimlar: [{ id: "a", tur: "ajan" }] }), key, owner);
  flow("p1-flow", P1, member.id);
  flow("p1-flow-other", P1, admin.id);
  flow("p2-flow", P2, admin.id);
  return {
    admin,
    member,
    p1Session: "p1-session",
    p2Session: "p2-session",
    nullSession: "null-session",
    p1Run: "p1-run",
    p1RunOther: "p1-run-other",
    p2Run: "p2-run",
    p1Flow: "p1-flow",
    p1FlowOther: "p1-flow-other",
    p2Flow: "p2-flow",
  };
}

module.exports = { seedTwoProjects, P1, P2 };
