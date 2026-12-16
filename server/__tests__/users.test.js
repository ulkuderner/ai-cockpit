/**
 * @file Tests for the user store and project_key backfill.
 * @author Caglar Ulkuderner
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccam-users-"));
process.env.CLAUDE_HOME = path.join(root, "claude");
process.env.DASHBOARD_DATA_DIR = path.join(root, "data");
process.env.DASHBOARD_DB_PATH = path.join(root, "test.db");
const { db, backfillProjectKeys } = require("../db");
const users = require("../lib/users");

test("hasUsers, createUser defaults, email lowercased", () => {
  assert.equal(users.hasUsers(), false);
  const u = users.createUser({ email: "Ali@Profelis.com.tr" });
  assert.equal(users.hasUsers(), true);
  assert.equal(users.findUserByEmail("ali@profelis.com.tr").id, u.id);
  assert.equal(u.role, "member");
  assert.equal(u.all_projects, 1);
  assert.equal(users.updateUser(u.id, { role: "lead", active: false }).role, "lead");
});

test("project access round trip and hashing", () => {
  const u = users.createUser({ email: "b@profelis.com.tr" });
  users.setProjectAccess(u.id, ["x", "y"]);
  assert.deepEqual(users.getProjectAccess(u.id).sort(), ["x", "y"]);
  assert.match(users.hashSecret("a"), /^[0-9a-f]{64}$/);
  assert.notEqual(users.newSecret(), users.newSecret());
});

test("backfill fills only NULL project_key and is idempotent", () => {
  db.prepare("INSERT INTO sessions (id, cwd, repo_remote_url) VALUES (?, ?, ?)").run(
    "s1",
    "/nonexistent/p",
    "git@github.com:a/b.git"
  );
  db.prepare(
    "INSERT INTO sessions (id, cwd, repo_remote_url, project_key) VALUES (?, ?, ?, ?)"
  ).run("s2", "/nonexistent/p", "git@github.com:a/b.git", "keep");
  backfillProjectKeys();
  backfillProjectKeys();
  const k = (id) => db.prepare("SELECT project_key k FROM sessions WHERE id=?").get(id).k;
  assert.equal(k("s1"), "github.com/a/b");
  assert.equal(k("s2"), "keep");
  assert.ok(users.listProjectKeys().includes("github.com/a/b"));
});
