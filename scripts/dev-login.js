#!/usr/bin/env node
/**
 * @file Development only: print a session cookie for an existing user.
 * Usage: node scripts/dev-login.js <email>   (DASHBOARD_DB_PATH selects the database)
 * Refuses under NODE_ENV=production or when the cockpit binds a non-loopback host.
 */

const { resolveHost } = require("../server/lib/security");

const host = resolveHost();
if (
  process.env.NODE_ENV === "production" ||
  !["127.0.0.1", "localhost", "::1", "[::1]"].includes(host.toLowerCase())
) {
  console.error(
    "dev-login yalnız geliştirme ortamında çalışır (production ya da loopback dışı bağlama)."
  );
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
