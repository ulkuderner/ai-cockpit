/**
 * @file Admin user management (/api/users) and the caller's own profile and agent tokens (/api/me).
 * Route permissions live in server/lib/permissions.js (kullanici:yonet / token:kendi).
 */

const express = require("express");
const { X509Certificate } = require("node:crypto");
const { db } = require("../db");
const { ROLE_PERMISSIONS } = require("../lib/permissions");
const {
  getUser,
  listUsers,
  updateUser,
  setProjectAccess,
  getProjectAccess,
  listProjectKeys,
  createAgentToken,
  listAgentTokens,
  revokeAgentToken,
} = require("../lib/users");

const err = (res, status, code, message) => res.status(status).json({ error: { code, message } });
const withProjects = (u) => ({ ...u, projects: getProjectAccess(u.id) });
const isStr = (v, max = 200) => typeof v === "string" && v.length <= max;

const users = express.Router();

users.get("/", (_req, res) => res.json({ users: listUsers().map(withProjects) }));
users.get("/projects", (_req, res) => res.json({ projects: listProjectKeys() }));

users.patch("/:id", (req, res) => {
  const target = getUser(req.params.id);
  if (!target) return err(res, 404, "NOT_FOUND", "kullanıcı bulunamadı");
  const b = req.body || {};
  const patch = {};
  if (b.role !== undefined) {
    if (!Object.hasOwn(ROLE_PERMISSIONS, b.role))
      return err(res, 400, "INVALID_INPUT", "geçersiz rol");
    patch.role = b.role;
  }
  if (b.active !== undefined) patch.active = !!b.active;
  if (b.all_projects !== undefined) patch.all_projects = !!b.all_projects;
  if (b.git_username !== undefined) {
    if (b.git_username !== null && !isStr(b.git_username)) {
      return err(res, 400, "INVALID_INPUT", "geçersiz git kullanıcı adı");
    }
    patch.git_username = b.git_username;
  }
  if (
    b.projects !== undefined &&
    (!Array.isArray(b.projects) || !b.projects.every((k) => isStr(k, 500)))
  ) {
    return err(res, 400, "INVALID_INPUT", "projects bir metin listesi olmalı");
  }
  const loses =
    target.active &&
    target.role === "admin" &&
    ((patch.role && patch.role !== "admin") || patch.active === false);
  if (loses) {
    const n = db
      .prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1")
      .get().n;
    if (n <= 1) {
      return err(res, 409, "LAST_ADMIN", "son etkin yönetici kaldırılamaz veya pasifleştirilemez");
    }
  }
  updateUser(target.id, patch);
  if (b.projects !== undefined) setProjectAccess(target.id, b.projects);
  res.json({ user: withProjects(getUser(target.id)) });
});

const me = express.Router();
const real = (req, res) => {
  if (req.user && !req.user.system) return req.user;
  err(res, 400, "NO_USER", "bu uç oturum açmış bir kullanıcı gerektirir");
  return null;
};

me.get("/", (req, res) => {
  const u = real(req, res);
  if (u) res.json({ user: withProjects(getUser(u.id)), permissions: ROLE_PERMISSIONS[u.role] });
});

me.patch("/", (req, res) => {
  const u = real(req, res);
  if (!u) return;
  const b = req.body || {};
  const patch = {};
  for (const k of ["name", "git_username"]) {
    if (b[k] === undefined) continue;
    if (b[k] !== null && !isStr(b[k])) return err(res, 400, "INVALID_INPUT", `geçersiz ${k}`);
    patch[k] = b[k];
  }
  res.json({ user: withProjects(updateUser(u.id, patch)) });
});

// Agent connect info: SHA-256 fingerprint and port of the agent HTTPS listener (null without one).
me.get("/server-info", (_req, res) => {
  const { DASHBOARD_TLS_CERT_FILE: cert, DASHBOARD_TLS_KEY_FILE: key } = process.env;
  let fingerprint = null;
  let tlsPort = null;
  if (cert && key) {
    tlsPort =
      Number.parseInt(process.env.DASHBOARD_TLS_PORT || "", 10) ||
      Number.parseInt(process.env.DASHBOARD_PORT || "4820", 10) + 1;
    try {
      fingerprint = new X509Certificate(require("fs").readFileSync(cert)).fingerprint256;
    } catch {
      /* unreadable cert: no fingerprint */
    }
  }
  res.json({ fingerprint, tlsPort });
});

me.get("/tokens", (req, res) => {
  const u = real(req, res);
  if (u) res.json({ tokens: listAgentTokens(u.id) });
});

me.post("/tokens", (req, res) => {
  const u = real(req, res);
  if (!u) return;
  const label = req.body?.label ?? null;
  if (label !== null && !isStr(label, 80)) return err(res, 400, "INVALID_INPUT", "geçersiz etiket");
  // The plain token is returned only here; the DB keeps its hash.
  res.status(201).json({ ...createAgentToken(u.id, label), label });
});

me.delete("/tokens/:id", (req, res) => {
  const u = real(req, res);
  if (!u) return;
  if (!revokeAgentToken(u.id, req.params.id)) return err(res, 404, "NOT_FOUND", "token bulunamadı");
  res.json({ ok: true });
});

module.exports = { usersRouter: users, meRouter: me };
