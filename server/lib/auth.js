/**
 * @file auth.js
 * @description Identity middleware and cookie sessions for multi-user mode.
 * With no active users the server behaves exactly like the old tokenGuard.
 */

const { db } = require("../db");
const { hashSecret, newSecret, getUser, hasUsers } = require("./users");
const {
  tokenGuard,
  tokensMatch,
  extractToken,
  getDashboardToken,
  isHostAllowed,
  TOKEN_EXEMPT_PREFIXES,
} = require("./security");

const COOKIE = "cockpit_session";
const TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SYSTEM_USER = Object.freeze({ id: "system", role: "admin", all_projects: 1, system: true });
const EXEMPT = [...TOKEN_EXEMPT_PREFIXES, "/auth"];
const isExempt = (p) => EXEMPT.some((x) => p === x || p.startsWith(x + "/"));

const isMultiUser = () => hasUsers();

function createSession(userId) {
  const cookieValue = newSecret();
  const expiresAt = new Date(Date.now() + TTL_MS).toISOString();
  db.prepare("INSERT INTO user_sessions (id_hash, user_id, expires_at) VALUES (?, ?, ?)").run(
    hashSecret(cookieValue),
    userId,
    expiresAt
  );
  return { cookieValue, expiresAt };
}

const destroySession = (cookieValue) =>
  db.prepare("DELETE FROM user_sessions WHERE id_hash = ?").run(hashSecret(cookieValue));

function readCookie(req, name = COOKIE) {
  for (const part of String(req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

function setSessionCookie(req, res, cookieValue, expiresAt) {
  res.cookie(COOKIE, cookieValue, {
    httpOnly: true,
    sameSite: "lax",
    secure: !!req.secure,
    path: "/",
    expires: new Date(expiresAt),
  });
}

const clearSessionCookie = (req, res) =>
  res.clearCookie(COOKIE, { httpOnly: true, sameSite: "lax", secure: !!req.secure, path: "/" });

/** Resolve the caller; sets req.authVia ("bearer" | "cookie"). Bearer wins over cookie. */
function userFromRequest(req) {
  const token = getDashboardToken();
  if (token && tokensMatch(extractToken(req), token)) {
    req.authVia = "bearer";
    return SYSTEM_USER;
  }
  const value = readCookie(req);
  if (!value) return null;
  const idHash = hashSecret(value);
  const row = db
    .prepare("SELECT user_id, expires_at FROM user_sessions WHERE id_hash = ?")
    .get(idHash);
  if (!row) return null;
  if (row.expires_at <= new Date().toISOString()) {
    db.prepare("DELETE FROM user_sessions WHERE id_hash = ?").run(idHash);
    return null;
  }
  const user = getUser(row.user_id);
  if (!user || !user.active) return null;
  const expiresAt = new Date(Date.now() + TTL_MS).toISOString();
  db.prepare("UPDATE user_sessions SET expires_at = ? WHERE id_hash = ?").run(expiresAt, idHash);
  req.authVia = "cookie";
  req.sessionHash = idHash;
  req.sessionExpiresAt = expiresAt;
  return user;
}

/** The active user behind a still-valid session hash, or null (logged out, expired, deactivated). */
function sessionUser(idHash) {
  const row = db
    .prepare("SELECT user_id FROM user_sessions WHERE id_hash = ? AND expires_at > ?")
    .get(idHash, new Date().toISOString());
  const user = row && getUser(row.user_id);
  return user && user.active ? user : null;
}

function authGuard(req, res, next) {
  if (!isMultiUser()) {
    req.user = SYSTEM_USER;
    return tokenGuard(req, res, next);
  }
  const user = userFromRequest(req);
  if (user) {
    req.user = user;
    if (req.authVia === "cookie") setSessionCookie(req, res, readCookie(req), req.sessionExpiresAt);
    return next();
  }
  if (isExempt(req.path)) return next();
  return res.status(401).json({
    code: "login_required",
    error: { code: "EUNAUTHORIZED", message: "oturum açmanız gerekiyor" },
  });
}

const UNSAFE = new Set(["POST", "PUT", "PATCH", "DELETE"]);

// shortcut: a cookie request with no Origin header passes (SameSite=Lax already blocks
// cross-site sends); tighten if a client that omits Origin is ever a risk.
function csrfGuard(req, res, next) {
  if (req.authVia !== "cookie" || !UNSAFE.has(req.method)) return next();
  const origin = req.headers.origin;
  if (origin !== undefined) {
    let host = null;
    try {
      host = new URL(origin).host;
    } catch {
      /* "null" or malformed -> reject */
    }
    if (!host || !isHostAllowed(host)) {
      return res
        .status(403)
        .json({ error: { code: "ECSRF", message: "istek kaynağı izinli değil" } });
    }
  }
  return next();
}

module.exports = {
  SYSTEM_USER,
  isMultiUser,
  createSession,
  destroySession,
  userFromRequest,
  sessionUser,
  readCookie,
  authGuard,
  csrfGuard,
  setSessionCookie,
  clearSessionCookie,
};
