/**
 * @file scope.js
 * @description Per-project read scoping. scopeFor() is deliberately uncached: it reads the
 * database on every call so a revoked project takes effect on the next request.
 */

const { can } = require("./permissions");
const { getProjectAccess } = require("./users");

/** null = unrestricted, otherwise the Set of project keys the user may see. */
function scopeFor(user) {
  // authGuard always sets req.user; routers mounted without it (unit tests) stay unscoped.
  if (!user) return null;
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

module.exports = { scopeFor, projectKeys, scopeSql, sessionIdScopeSql, ownerSql, canSeeProject };
