#!/usr/bin/env node
/**
 * @file Development only: print a session cookie for an existing user.
 * Usage: node scripts/dev-login.js <email>   (DASHBOARD_DB_PATH selects the database)
 * Refuses under NODE_ENV=production, a non-loopback bind, DASHBOARD_ALLOWED_HOSTS, a Google client with a
 * non-loopback redirect, or when DASHBOARD_DB_PATH is not set. Use with a temp instance started with
 * DASHBOARD_SKIP_HOOK_INSTALL=1.
 */

const { resolveHost } = require("../server/lib/security");
const { loadAuthConfig } = require("../server/lib/auth-config");

const LOOPBACK = ["127.0.0.1", "localhost", "::1", "[::1]"];
const isLoop = (h) => LOOPBACK.includes(String(h).toLowerCase());
const redirectHost = (u) => {
  try {
    return new URL(u).hostname;
  } catch {
    return "";
  }
};

function refusal() {
  if (process.env.NODE_ENV === "production") return "NODE_ENV=production";
  if (!isLoop(resolveHost())) return "kokpit loopback dışında bağlı";
  if ((process.env.DASHBOARD_ALLOWED_HOSTS || "").trim()) return "DASHBOARD_ALLOWED_HOSTS dolu";
  if (!(process.env.DASHBOARD_DB_PATH || "").trim())
    return "DASHBOARD_DB_PATH açıkça verilmeli (varsayılan veritabanına yazılmaz)";
  const g = loadAuthConfig();
  if (g.clientId && !isLoop(redirectHost(g.redirectUri)))
    return "Google istemcisi loopback dışı yönlendirmeyle ayarlı";
  return null;
}
const why = refusal();
if (why) {
  console.error(`dev-login yalnız geliştirme ortamında çalışır: ${why}.`);
  process.exit(1);
}
const email = process.argv[2];
if (!email) {
  console.error("Kullanım: node scripts/dev-login.js <eposta>");
  process.exit(1);
}
const { findUserByEmail } = require("../server/lib/users");
const { createSession } = require("../server/lib/auth");
const user = findUserByEmail(email);
if (!user) {
  console.error(`Kullanıcı bulunamadı: ${email}`);
  process.exit(1);
}
console.log(`cockpit_session=${createSession(user.id).cookieValue}`);
