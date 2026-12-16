/**
 * @file Google OIDC configuration: ~/.ai-cockpit/auth.json, then COCKPIT_* env vars (env wins).
 */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const authFile = () =>
  path.join(process.env.AI_COCKPIT_HOME || path.join(os.homedir(), ".ai-cockpit"), "auth.json");

// Only https endpoints (or loopback, for tests) may receive the client secret and codes.
function safeUrl(u, dflt) {
  try {
    const x = new URL(u);
    const loop = ["127.0.0.1", "localhost", "[::1]"].includes(x.hostname);
    if (x.protocol === "https:" || (x.protocol === "http:" && loop)) return u;
  } catch {
    /* fall through to default */
  }
  return dflt;
}

function loadAuthConfig() {
  let f = {};
  try {
    f = JSON.parse(fs.readFileSync(authFile(), "utf8")) || {};
  } catch {
    /* missing or unreadable file -> env only */
  }
  const g = f.google || {};
  const e = process.env;
  return {
    clientId: e.COCKPIT_GOOGLE_CLIENT_ID || g.clientId || null,
    clientSecret: e.COCKPIT_GOOGLE_CLIENT_SECRET || g.clientSecret || null,
    redirectUri: e.COCKPIT_GOOGLE_REDIRECT_URI || g.redirectUri || null,
    allowedDomain: String(e.COCKPIT_ALLOWED_DOMAIN || f.allowedDomain || "").toLowerCase() || null,
    localOwnerEmail: e.COCKPIT_LOCAL_OWNER_EMAIL || f.localOwnerEmail || null,
    tokenUrl: safeUrl(f.tokenUrl, "https://oauth2.googleapis.com/token"),
    authUrl: safeUrl(f.authUrl, "https://accounts.google.com/o/oauth2/v2/auth"),
  };
}

module.exports = { loadAuthConfig };
