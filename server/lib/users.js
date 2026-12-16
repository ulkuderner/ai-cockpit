/**
 * @file User store: users, project access and secret hashing helpers.
 * @author Caglar Ulkuderner
 */

const crypto = require("node:crypto");
const { db } = require("../db");

const hashSecret = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
const newSecret = () => crypto.randomBytes(32).toString("base64url");

const COLS = "id, email, name, role, git_username, active, all_projects, created_at, last_login_at";
const PATCHABLE = [
  "email",
  "name",
  "role",
  "git_username",
  "active",
  "all_projects",
  "last_login_at",
];

const getUser = (id) => db.prepare(`SELECT ${COLS} FROM users WHERE id = ?`).get(id) || null;
const findUserByEmail = (email) =>
  db.prepare(`SELECT ${COLS} FROM users WHERE email = ?`).get(String(email).trim().toLowerCase()) ||
  null;
const listUsers = () => db.prepare(`SELECT ${COLS} FROM users ORDER BY created_at, email`).all();
const hasUsers = () => !!db.prepare("SELECT 1 FROM users WHERE active = 1 LIMIT 1").get();

function createUser({ email, name = null, role = "member", allProjects = true }) {
  const id = crypto.randomUUID();
  db.prepare("INSERT INTO users (id, email, name, role, all_projects) VALUES (?, ?, ?, ?, ?)").run(
    id,
    String(email).trim().toLowerCase(),
    name,
    role,
    allProjects ? 1 : 0
  );
  return getUser(id);
}

function updateUser(id, patch) {
  const keys = Object.keys(patch).filter((k) => PATCHABLE.includes(k));
  if (keys.length) {
    const val = (k) => {
      const v = patch[k];
      if (k === "email") return String(v).trim().toLowerCase();
      return typeof v === "boolean" ? (v ? 1 : 0) : v;
    };
    db.prepare(`UPDATE users SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`).run(
      ...keys.map(val),
      id
    );
  }
  return getUser(id);
}

const setProjectAccess = (userId, keys) =>
  db.transaction(() => {
    db.prepare("DELETE FROM project_access WHERE user_id = ?").run(userId);
    const ins = db.prepare(
      "INSERT OR IGNORE INTO project_access (user_id, project_key) VALUES (?, ?)"
    );
    for (const k of keys) ins.run(userId, k);
  })();
const getProjectAccess = (userId) =>
  db
    .prepare("SELECT project_key FROM project_access WHERE user_id = ?")
    .all(userId)
    .map((r) => r.project_key);
const listProjectKeys = () =>
  db
    .prepare(
      `SELECT project_key FROM sessions WHERE project_key IS NOT NULL
       UNION SELECT project_key FROM dashboard_runs WHERE project_key IS NOT NULL
       UNION SELECT project_key FROM flow_runs WHERE project_key IS NOT NULL
       ORDER BY 1`
    )
    .all()
    .map((r) => r.project_key);

module.exports = {
  hashSecret,
  newSecret,
  createUser,
  findUserByEmail,
  getUser,
  updateUser,
  listUsers,
  hasUsers,
  setProjectAccess,
  getProjectAccess,
  listProjectKeys,
};
