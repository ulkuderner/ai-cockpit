/**
 * @file scope.js
 * @description Per-project read scoping. scopeFor() is deliberately uncached: it reads the
 * database on every call so a revoked project takes effect on the next request.
 */

const fs = require("fs");
const { db } = require("../db");
const { can } = require("./permissions");
const { getProjectAccess, hasUsers } = require("./users");
const { projectKey, normalizeRemote, originUrl } = require("./project-key");

/** null = unrestricted, otherwise the Set of project keys the user may see. */
function scopeFor(user) {
  // Fail closed without a user once users exist; with none (single-user mode) nothing is scoped.
  if (!user) return hasUsers() ? new Set() : null;
  if (user.system || can(user, "proje:tumu") || user.all_projects) return null;
  return new Set(getProjectAccess(user.id));
}

/** scopeFor as an array (JSON-safe for worker queries), null = unrestricted. */
const projectKeys = (user) => {
  const keys = scopeFor(user);
  return keys ? [...keys] : null;
};

/** SQL predicate on a project_key column. NULL project_key never matches a restricted user. */
function scopeSql(user, column = "s.project_key") {
  const keys = scopeFor(user);
  if (!keys) return { sql: "1=1", params: [] };
  if (keys.size === 0) return { sql: "0=1", params: [] };
  return { sql: `${column} IN (${[...keys].map(() => "?").join(", ")})`, params: [...keys] };
}

/** Same filter for tables that only carry a session id (agents, events, token_usage). */
function sessionIdScopeSql(user, sessionIdCol) {
  const s = scopeSql(user, "project_key");
  if (s.sql === "1=1") return s;
  return { sql: `${sessionIdCol} IN (SELECT id FROM sessions WHERE ${s.sql})`, params: s.params };
}

/** `?owner=me` is a view filter, not a security boundary. */
function ownerSql(req, column = "s.owner_user_id") {
  if (req.query?.owner === "me" && req.user?.id)
    return { sql: `${column} = ?`, params: [req.user.id] };
  return { sql: "1=1", params: [] };
}

function canSeeProject(user, key) {
  const keys = scopeFor(user);
  return !keys || (key != null && keys.has(key));
}

/**
 * Keys a directory can carry: its git origin remote and its machine-local key. The real path is
 * used, so ".." and symlinks resolve to the directory they actually reach.
 */
function cwdKeys(cwd) {
  if (typeof cwd !== "string" || !cwd) return [];
  let real;
  try {
    real = fs.realpathSync(cwd);
  } catch {
    return [];
  }
  return [projectKey({ remoteUrl: originUrl(real) }), projectKey({ cwd: real })].filter(Boolean);
}

function cwdAllowed(user, cwd) {
  const keys = scopeFor(user);
  return !keys || cwdKeys(cwd).some((k) => keys.has(k));
}

/** Throws 403 when cwd resolves to no project the user may work in. */
function assertCwdAllowed(user, cwd) {
  if (!cwdAllowed(user, cwd))
    throw Object.assign(new Error("Bu projeye erişiminiz yok"), { status: 403, code: "EPROJECT" });
}

/** Whether the user may see a row of a table with a project_key column (dashboard_runs, flow_runs). */
function canSeeRow(user, table, id) {
  if (!scopeFor(user)) return true;
  const row = db.prepare(`SELECT project_key FROM ${table} WHERE id = ?`).get(id);
  return canSeeProject(user, row?.project_key);
}

/**
 * Broadcast types with no project data that go to every user: the app update notice and the
 * "all alerts acknowledged" nudge (an alert row carries session_id and is resolved instead).
 * Any other type is default closed.
 */
const SYSTEM_EVENT_TYPES = new Set(["update_status", "alert_updated"]);

/**
 * Project of a broadcast/push payload. undefined = system event (everyone), null = project unknown
 * (unrestricted users only). Order: data.project_key, the session, then the run tables; with no ids,
 * only SYSTEM_EVENT_TYPES are undefined.
 */
function projectKeyForPayload(type, data) {
  if (!data || typeof data !== "object") data = {};
  if ("project_key" in data) return data.project_key ?? null;
  const t = String(type || "");
  const sid =
    data.session_id ??
    data.sessionId ??
    data.session?.id ??
    (t.startsWith("session_") ? data.id : null);
  if (sid) {
    return (
      db.prepare("SELECT project_key FROM sessions WHERE id = ?").get(sid)?.project_key ?? null
    );
  }
  const rid = data.run_id ?? data.runId ?? (t.startsWith("run_") ? data.id : null);
  if (rid) {
    for (const table of ["dashboard_runs", "flow_runs"]) {
      const row = db.prepare(`SELECT project_key FROM ${table} WHERE id = ?`).get(rid);
      if (row) return row.project_key ?? null;
    }
    return null;
  }
  if ("session_id" in data) return null;
  return SYSTEM_EVENT_TYPES.has(type) ? undefined : null;
}

/** Project keys of the work board: its hosted repo and its local checkout. */
function boardKeys(cfg) {
  const host = cfg.host || (cfg.provider === "gitlab" ? "gitlab.com" : "github.com");
  const hosted =
    cfg.provider !== "local" && cfg.repo && normalizeRemote(`https://${host}/${cfg.repo}`);
  return [hosted, ...cwdKeys(cfg.localPath)].filter(Boolean);
}

function canSeeBoard(user, cfg) {
  const keys = scopeFor(user);
  return !keys || (!!cfg && boardKeys(cfg).some((k) => keys.has(k)));
}

module.exports = {
  canSeeBoard,
  scopeFor,
  projectKeys,
  scopeSql,
  sessionIdScopeSql,
  ownerSql,
  canSeeProject,
  cwdKeys,
  originUrl,
  cwdAllowed,
  assertCwdAllowed,
  canSeeRow,
  projectKeyForPayload,
  SYSTEM_EVENT_TYPES,
};
