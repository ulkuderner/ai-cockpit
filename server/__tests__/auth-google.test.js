/**
 * @file Tests for Google OIDC login against a fake token endpoint.
 */

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const crypto = require("node:crypto");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccam-auth-google-"));
process.env.CLAUDE_HOME = path.join(root, "claude");
process.env.DASHBOARD_CODEX_HOME = path.join(root, "codex");
process.env.DASHBOARD_DATA_DIR = path.join(root, "data");
process.env.DASHBOARD_DB_PATH = path.join(root, "test.db");
process.env.AI_COCKPIT_HOME = path.join(root, "home");
process.env.DASHBOARD_REMOTE_SYNC_MS = "0";
delete process.env.DASHBOARD_TOKEN;
delete process.env.DASHBOARD_TOKEN_FILE;
const { createApp, startServer } = require("../index");
const { db } = require("../db");
const users = require("../lib/users");

let server, base, fake;
let challenge = null; // code_challenge from the last start
let payload = {}; // what the fake token endpoint returns as id_token payload
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");

before(async () => {
  fake = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const b = new URLSearchParams(raw);
      const ok =
        crypto
          .createHash("sha256")
          .update(b.get("code_verifier") || "")
          .digest("base64url") === challenge &&
        b.get("client_secret") === "csecret" &&
        b.get("redirect_uri") === process.env.COCKPIT_GOOGLE_REDIRECT_URI &&
        b.get("grant_type") === "authorization_code";
      if (!ok) payload = null;
      res.setHeader("content-type", "application/json");
      if (payload === null) return res.writeHead(400).end("{}");
      res.end(JSON.stringify({ id_token: `${b64({ alg: "none" })}.${b64(payload)}.sig` }));
    });
  });
  fake.listen(0);
  await once(fake, "listening");
  process.env.COCKPIT_GOOGLE_CLIENT_ID = "cid";
  process.env.COCKPIT_GOOGLE_CLIENT_SECRET = "csecret";
  process.env.COCKPIT_GOOGLE_REDIRECT_URI = "https://kokpit.example/api/auth/google/callback";
  process.env.COCKPIT_ALLOWED_DOMAIN = "profelis.com.tr";
  fs.mkdirSync(process.env.AI_COCKPIT_HOME, { recursive: true });
  fs.writeFileSync(
    path.join(process.env.AI_COCKPIT_HOME, "auth.json"),
    JSON.stringify({ tokenUrl: `http://127.0.0.1:${fake.address().port}/token` })
  );
  server = await startServer(createApp(), 0);
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(async () => {
  server.close();
  server.closeAllConnections();
  fake.close();
  await once(server, "close");
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const setCookies = (r) => r.headers.getSetCookie().map((c) => c.split(";")[0]);
const jar = (r) => setCookies(r).join("; ");

/** Run start, then callback with the given payload; opts can tamper with state. */
async function login(claims, { state } = {}) {
  const s = await fetch(`${base}/auth/google/start`, { redirect: "manual" });
  const loc = new URL(s.headers.get("location"));
  const nonce = loc.searchParams.get("nonce");
  challenge = loc.searchParams.get("code_challenge");
  payload = {
    iss: "https://accounts.google.com",
    aud: "cid",
    exp: Math.floor(Date.now() / 1000) + 600,
    nonce,
    email: "ali@profelis.com.tr",
    email_verified: true,
    hd: "profelis.com.tr",
    name: "Ali",
    ...claims,
  };
  const r = await fetch(
    `${base}/auth/google/callback?code=abc&state=${state ?? loc.searchParams.get("state")}`,
    { redirect: "manual", headers: { cookie: jar(s) } }
  );
  return { r, loc };
}
const dest = (r) => r.headers.get("location");

test("single-user mode: start -> 409, callback -> kurulum, no user created", async () => {
  const s = await fetch(`${base}/auth/google/start`, { redirect: "manual" });
  assert.equal(s.status, 409);
  const r = await fetch(`${base}/auth/google/callback?code=a&state=b`, { redirect: "manual" });
  assert.equal(dest(r), "/giris?hata=kurulum");
  assert.equal(users.hasUsers(), false);
  const me = await (await fetch(`${base}/auth/me`)).json();
  assert.equal(me.multiUser, false);
  users.createUser({ email: "admin@profelis.com.tr", role: "admin" });
});

test("start without config -> 503", async () => {
  const keep = process.env.COCKPIT_GOOGLE_CLIENT_ID;
  delete process.env.COCKPIT_GOOGLE_CLIENT_ID;
  try {
    assert.equal((await fetch(`${base}/auth/google/start`, { redirect: "manual" })).status, 503);
  } finally {
    process.env.COCKPIT_GOOGLE_CLIENT_ID = keep;
  }
});

test("start redirects with hd, scope and S256 PKCE", async () => {
  const s = await fetch(`${base}/auth/google/start`, { redirect: "manual" });
  assert.equal(s.status, 302);
  const q = new URL(s.headers.get("location")).searchParams;
  assert.equal(q.get("hd"), "profelis.com.tr");
  assert.equal(q.get("scope"), "openid email profile");
  assert.equal(q.get("code_challenge_method"), "S256");
  assert.ok(setCookies(s).some((c) => c.startsWith("cockpit_oidc=")));
});

test("rejections map to error codes", async () => {
  for (const [claims, code] of [
    [{ hd: "gmail.com", email: "x@gmail.com" }, "alan"],
    [{ email_verified: false }, "dogrulanmamis"],
    [{ aud: "other" }, "takas"],
    [{ iss: "evil.example" }, "takas"],
    [{ exp: 1 }, "takas"],
    [{ nonce: "wrong" }, "takas"],
  ]) {
    const { r } = await login(claims);
    assert.equal(dest(r), `/giris?hata=${code}`, JSON.stringify(claims));
    assert.ok(!setCookies(r).some((c) => c.startsWith("cockpit_session=")));
  }
  assert.equal(users.listUsers().length, 1);
  assert.equal(dest((await login({}, { state: "tampered" })).r), "/giris?hata=durum");
  payload = null;
  const s = await fetch(`${base}/auth/google/start`, { redirect: "manual" });
  const sq = new URL(s.headers.get("location")).searchParams;
  challenge = sq.get("code_challenge");
  const st = sq.get("state");
  const r = await fetch(`${base}/auth/google/callback?code=abc&state=${st}`, {
    redirect: "manual",
    headers: { cookie: jar(s) },
  });
  assert.equal(dest(r), "/giris?hata=takas");
});

test("callback without the oidc cookie -> durum", async () => {
  const r = await fetch(`${base}/auth/google/callback?code=a&state=b`, { redirect: "manual" });
  assert.equal(dest(r), "/giris?hata=durum");
});

test("happy path creates a member, sets session, /me, logout", async () => {
  const { r } = await login({});
  assert.equal(r.status, 302);
  assert.equal(dest(r), "/");
  const sess = setCookies(r).find((c) => c.startsWith("cockpit_session="));
  assert.ok(sess);
  const me = await (await fetch(`${base}/auth/me`, { headers: { cookie: sess } })).json();
  assert.equal(me.user.role, "member");
  assert.equal(me.multiUser, true);
  assert.ok(users.findUserByEmail("ali@profelis.com.tr").last_login_at);
  const out = await fetch(`${base}/auth/logout`, { method: "POST", headers: { cookie: sess } });
  assert.equal(out.status, 204);
  assert.equal((await fetch(`${base}/auth/me`, { headers: { cookie: sess } })).status, 401);
  assert.equal((await fetch(`${base}/auth/me`)).status, 401);
});

test("mixed-case email matches existing user; passive user -> pasif", async () => {
  const before = users.findUserByEmail("ali@profelis.com.tr").id;
  const { r } = await login({ email: "Ali@Profelis.com.tr" });
  assert.equal(dest(r), "/");
  assert.equal(users.findUserByEmail("ali@profelis.com.tr").id, before);
  users.updateUser(before, { active: false });
  const p = await login({});
  assert.equal(dest(p.r), "/giris?hata=pasif");
  assert.ok(!setCookies(p.r).some((c) => c.startsWith("cockpit_session=")));
});

test("tampered oidc cookie -> durum; Google error param -> durum", async () => {
  const s = await fetch(`${base}/auth/google/start`, { redirect: "manual" });
  const st = new URL(s.headers.get("location")).searchParams.get("state");
  const c = jar(s);
  const bad = c.slice(0, -1) + (c.endsWith("A") ? "B" : "A");
  const r = await fetch(`${base}/auth/google/callback?code=a&state=${st}`, {
    redirect: "manual",
    headers: { cookie: bad },
  });
  assert.equal(dest(r), "/giris?hata=durum");
  const e = await fetch(`${base}/auth/google/callback?error=access_denied&state=${st}`, {
    redirect: "manual",
    headers: { cookie: c },
  });
  assert.equal(dest(e), "/giris?hata=durum");
});

test("non-https non-loopback tokenUrl is ignored", () => {
  const f = path.join(process.env.AI_COCKPIT_HOME, "auth.json");
  const keep = fs.readFileSync(f, "utf8");
  fs.writeFileSync(
    f,
    JSON.stringify({ tokenUrl: "http://evil.example/t", authUrl: "http://evil.example/a" })
  );
  try {
    const c = require("../lib/auth-config").loadAuthConfig();
    assert.equal(c.tokenUrl, "https://oauth2.googleapis.com/token");
    assert.equal(c.authUrl, "https://accounts.google.com/o/oauth2/v2/auth");
  } finally {
    fs.writeFileSync(f, keep);
  }
});
