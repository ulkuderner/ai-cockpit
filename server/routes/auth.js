/**
 * @file Google OIDC login, logout and /me. The id_token comes straight from Google's token
 * endpoint over TLS, so its signature is not verified (OIDC Core 3.1.3.7).
 */

const crypto = require("node:crypto");
const express = require("express");
const { ROLE_PERMISSIONS } = require("../lib/permissions");
const { loadAuthConfig } = require("../lib/auth-config");
const { createUser, findUserByEmail, updateUser } = require("../lib/users");
const {
  SYSTEM_USER,
  isMultiUser,
  createSession,
  destroySession,
  readCookie,
  setSessionCookie,
  clearSessionCookie,
} = require("../lib/auth");

const router = express.Router();
const OIDC = "cockpit_oidc";
const OIDC_TTL_MS = 10 * 60 * 1000;
const b64 = (b) => Buffer.from(b).toString("base64url");

// The HMAC key is derived from the client secret (no extra key file); rotating the secret
// only invalidates logins already in flight.
const hmacKey = (cfg) =>
  crypto.createHash("sha256").update(`cockpit-oidc:${cfg.clientSecret}`).digest();
const sign = (cfg, body) =>
  crypto.createHmac("sha256", hmacKey(cfg)).update(body).digest("base64url");

function packCookie(cfg, data) {
  const body = b64(JSON.stringify({ ...data, e: Date.now() + OIDC_TTL_MS }));
  return `${body}.${sign(cfg, body)}`;
}

function unpackCookie(cfg, value) {
  const [body, mac, extra] = String(value || "").split(".");
  if (!body || !mac || extra !== undefined) return null;
  const want = Buffer.from(sign(cfg, body));
  const got = Buffer.from(mac);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
  try {
    const d = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    return d.e > Date.now() ? d : null;
  } catch {
    return null;
  }
}

const oidcCookieOpts = (req) => ({
  httpOnly: true,
  sameSite: "lax",
  secure: !!req.secure,
  path: "/api/auth",
});
const fail = (req, res, code) => {
  res.clearCookie(OIDC, oidcCookieOpts(req));
  res.redirect(302, `/giris?hata=${code}`);
};

const configured = (c) => c.clientId && c.clientSecret && c.redirectUri && c.allowedDomain;

router.get("/google/start", (req, res) => {
  if (!isMultiUser()) {
    return res.status(409).json({
      error: {
        code: "ESETUP",
        message:
          "Önce ilk yöneticiyi komut satırından açın: ai-cockpit user add <eposta> --role admin",
      },
    });
  }
  const cfg = loadAuthConfig();
  if (!configured(cfg)) {
    return res
      .status(503)
      .json({ error: { code: "ENOAUTH", message: "Google girişi yapılandırılmamış" } });
  }
  const state = crypto.randomBytes(16).toString("base64url");
  const nonce = crypto.randomBytes(16).toString("base64url");
  const verifier = crypto.randomBytes(32).toString("base64url");
  res.cookie(OIDC, packCookie(cfg, { s: state, n: nonce, v: verifier }), {
    ...oidcCookieOpts(req),
    maxAge: OIDC_TTL_MS,
  });
  const q = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    response_type: "code",
    scope: "openid email profile",
    state,
    nonce,
    hd: cfg.allowedDomain,
    code_challenge: crypto.createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  });
  res.redirect(302, `${cfg.authUrl}?${q}`);
});

async function exchange(cfg, code, verifier) {
  const r = await fetch(cfg.tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      redirect_uri: cfg.redirectUri,
      grant_type: "authorization_code",
      code_verifier: verifier,
    }),
  });
  if (!r.ok) throw new Error(`token endpoint ${r.status}`);
  const { id_token } = await r.json();
  return JSON.parse(Buffer.from(String(id_token).split(".")[1], "base64url").toString("utf8"));
}

router.get("/google/callback", async (req, res) => {
  try {
    await callback(req, res);
  } catch {
    if (!res.headersSent) fail(req, res, "takas");
  }
});

async function callback(req, res) {
  if (!isMultiUser()) return res.redirect(302, "/giris?hata=kurulum");
  const cfg = loadAuthConfig();
  if (!configured(cfg)) return res.redirect(302, "/giris?hata=takas");
  const saved = unpackCookie(cfg, readCookie(req, OIDC));
  const { state, code } = req.query;
  if (req.query.error) return fail(req, res, "durum");
  if (!saved || typeof state !== "string" || state !== saved.s) return fail(req, res, "durum");
  if (typeof code !== "string" || !code) return fail(req, res, "takas");
  let p;
  try {
    p = await exchange(cfg, code, saved.v);
  } catch {
    return fail(req, res, "takas");
  }
  const okIss = p.iss === "accounts.google.com" || p.iss === "https://accounts.google.com";
  const email = typeof p.email === "string" ? p.email.trim().toLowerCase() : "";
  if (
    !okIss ||
    p.aud !== cfg.clientId ||
    !(Number(p.exp) * 1000 > Date.now()) ||
    p.nonce !== saved.n
  ) {
    return fail(req, res, "takas");
  }
  if (p.email_verified !== true) return fail(req, res, "dogrulanmamis");
  if (
    String(p.hd || "").toLowerCase() !== cfg.allowedDomain ||
    !email.endsWith(`@${cfg.allowedDomain}`)
  ) {
    return fail(req, res, "alan");
  }
  const user = findUserByEmail(email) || createUser({ email, name: p.name || null });
  if (!user.active) return fail(req, res, "pasif");
  updateUser(user.id, { last_login_at: new Date().toISOString() });
  const { cookieValue, expiresAt } = createSession(user.id);
  res.clearCookie(OIDC, oidcCookieOpts(req));
  setSessionCookie(req, res, cookieValue, expiresAt);
  res.redirect(302, "/");
}

router.post("/logout", (req, res) => {
  const v = readCookie(req);
  if (v) destroySession(v);
  clearSessionCookie(req, res);
  res.status(204).end();
});

// Task 6 replaces this with can()-derived permissions.
const permissionsFor = (user) => [...(ROLE_PERMISSIONS[user.role] || [])];

router.get("/me", (req, res) => {
  if (!isMultiUser()) {
    return res.json({
      user: SYSTEM_USER,
      permissions: permissionsFor(SYSTEM_USER),
      multiUser: false,
    });
  }
  if (!req.user) {
    return res.status(401).json({
      code: "login_required",
      error: { code: "EUNAUTHORIZED", message: "oturum açmanız gerekiyor" },
    });
  }
  res.json({ user: req.user, permissions: permissionsFor(req.user), multiUser: true });
});

module.exports = router;
