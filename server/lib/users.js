/**
 * @file User store: users, project access and secret hashing helpers.
 * @author Caglar Ulkuderner
 */

const crypto = require("node:crypto");
const { db } = require("../db");
const { projectKey, originUrl } = require("./project-key");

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
const hasUsers = () => !!db.prepare("SELECT 1 FROM users LIMIT 1").get();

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

function createAgentToken(userId, label = null) {
  const token = newSecret();
  const id = crypto.randomUUID();
  db.prepare("INSERT INTO agent_tokens (id, user_id, label, token_hash) VALUES (?, ?, ?, ?)").run(
    id,
    userId,
    label,
    hashSecret(token)
  );
  return { id, token };
}

const listAgentTokens = (userId) =>
  db
    .prepare(
      "SELECT id, label, created_at, last_used_at, revoked_at FROM agent_tokens WHERE user_id = ? ORDER BY created_at"
    )
    .all(userId);

/** True when a live token of this user was revoked now. */
const revokeAgentToken = (userId, id) =>
  db
    .prepare(
      "UPDATE agent_tokens SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ? AND user_id = ? AND revoked_at IS NULL"
    )
    .run(id, userId).changes > 0;

/** The active user owning a live agent token (touches last_used_at), else null. */
function userForAgentToken(token) {
  if (typeof token !== "string" || !token) return null;
  const row = db
    .prepare(
      "SELECT id, user_id, label FROM agent_tokens WHERE token_hash = ? AND revoked_at IS NULL"
    )
    .get(hashSecret(token));
  const user = row && getUser(row.user_id);
  if (!user || !user.active) return null;
  db.prepare(
    "UPDATE agent_tokens SET last_used_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?"
  ).run(row.id);
  return { ...user, agentLabel: row.label || null };
}

/** Owner for unauthenticated local data: the localOwnerEmail user, or null. */
function localOwnerId() {
  try {
    const email = require("./auth-config").loadAuthConfig().localOwnerEmail;
    return (email && findUserByEmail(email)?.id) || null;
  } catch {
    return null;
  }
}

// Resolve who owns a row and which project it belongs to. sourceId (an SSH source) wins:
// owner = remote_sources.user_id and machine = its label, so local-only keys are not host-named.
function resolveStamp({ ownerUserId, sourceId, machine, ...rest }) {
  if (sourceId) {
    const src = db.prepare("SELECT user_id, label FROM remote_sources WHERE id = ?").get(sourceId);
    if (src) {
      ownerUserId = src.user_id || null;
      machine = src.label;
    }
  }
  return {
    owner: ownerUserId === undefined ? localOwnerId() : ownerUserId,
    key: projectKey({ ...rest, machine }),
  };
}

// Owner is set once and never changes. A machine-local key may be upgraded to a remote one
// when the repo remote shows up later.
function stampRow(table, id, opts) {
  const { owner, key } = resolveStamp(opts);
  db.prepare(
    `UPDATE ${table} SET owner_user_id = COALESCE(owner_user_id, ?),
       project_key = CASE WHEN ? IS NOT NULL AND (project_key IS NULL OR project_key LIKE 'yerel:%')
                          THEN ? ELSE project_key END WHERE id = ?`
  ).run(owner, key, key, id);
}
// The one exception to "owner never changes": a session spawned by a cockpit run belongs to the
// run's owner, even if the loopback hook first stamped it with the localOwnerEmail fallback.
function adoptRunOwner(sessionId) {
  const run = db
    .prepare(
      "SELECT owner_user_id FROM dashboard_runs WHERE session_id = ? AND owner_user_id IS NOT NULL LIMIT 1"
    )
    .get(sessionId);
  if (!run) return;
  db.prepare(
    "UPDATE sessions SET owner_user_id = ? WHERE id = ? AND (owner_user_id IS NULL OR owner_user_id = ?)"
  ).run(run.owner_user_id, sessionId, localOwnerId());
}
const stampSession = (sessionId, opts = {}) => {
  stampRow("sessions", sessionId, opts);
  if (opts.ownerUserId === undefined) adoptRunOwner(sessionId);
};
// Runs start in a local checkout: its origin remote gives the shared key when the caller has none.
const stampRun = (table, id, opts = {}) => {
  if (!["dashboard_runs", "flow_runs"].includes(table)) throw new Error(`bad table ${table}`);
  const remoteUrl = opts.remoteUrl === undefined ? originUrl(opts.cwd) : opts.remoteUrl;
  stampRow(table, id, { ...opts, remoteUrl });
};

/** Owner id for rows made by a logged-in caller; undefined (-> local owner) for system/anonymous. */
const ownerOfReq = (req) => (req?.user && !req.user.system ? req.user.id : undefined);

module.exports = {
  ownerOfReq,
  createAgentToken,
  listAgentTokens,
  revokeAgentToken,
  userForAgentToken,
  localOwnerId,
  stampSession,
  adoptRunOwner,
  stampRun,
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
