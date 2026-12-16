/**
 * @file scripts/dev-login.js: prints a cookie in dev, refuses in production / non-loopback bind.
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccam-devlogin-"));
const dbPath = path.join(root, "t.db");
const script = path.join(__dirname, "..", "..", "scripts", "dev-login.js");
const run = (args, env = {}) =>
  spawnSync(process.execPath, [script, ...args], {
    env: { ...process.env, DASHBOARD_DB_PATH: dbPath, DASHBOARD_DATA_DIR: root, ...env },
    encoding: "utf8",
  });

test("dev-login", () => {
  spawnSync(
    process.execPath,
    [
      path.join(__dirname, "..", "..", "scripts", "user.js"),
      "add",
      "a@profelis.com.tr",
      "--role",
      "admin",
    ],
    {
      env: { ...process.env, DASHBOARD_DB_PATH: dbPath, DASHBOARD_DATA_DIR: root },
    }
  );
  const ok = run(["a@profelis.com.tr"]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /^cockpit_session=[\w-]+\n$/);
  assert.equal(run(["a@profelis.com.tr"], { NODE_ENV: "production" }).status, 1);
  assert.equal(run(["a@profelis.com.tr"], { DASHBOARD_HOST: "0.0.0.0" }).status, 1);
  assert.equal(run(["nobody@profelis.com.tr"]).status, 1);
  assert.equal(
    run(["a@profelis.com.tr"], { DASHBOARD_ALLOWED_HOSTS: "kokpit.profelis.com.tr" }).status,
    1
  );
  assert.equal(run(["a@profelis.com.tr"], { DASHBOARD_DB_PATH: "" }).status, 1);
  const prodGoogle = {
    COCKPIT_GOOGLE_CLIENT_ID: "x",
    COCKPIT_GOOGLE_REDIRECT_URI: "https://kokpit.profelis.com.tr/api/auth/google/callback",
  };
  assert.equal(run(["a@profelis.com.tr"], prodGoogle).status, 1);
  const localGoogle = {
    COCKPIT_GOOGLE_CLIENT_ID: "x",
    COCKPIT_GOOGLE_REDIRECT_URI: "http://localhost:4899/api/auth/google/callback",
  };
  assert.equal(run(["a@profelis.com.tr"], localGoogle).status, 0);
  fs.rmSync(root, { recursive: true, force: true });
});
