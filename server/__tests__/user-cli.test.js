/**
 * @file Tests for the `ai-cockpit user` CLI (scripts/user.js).
 * @author Caglar Ulkuderner
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "ccam-user-cli-"));
const script = path.join(__dirname, "..", "..", "scripts", "user.js");
const run = (...args) =>
  spawnSync("node", [script, ...args], {
    encoding: "utf8",
    env: { ...process.env, DASHBOARD_DB_PATH: path.join(root, "test.db") },
  });

test("add + list shows email and role", () => {
  const add = run("add", "A@profelis.com.tr", "--role", "admin");
  assert.equal(add.status, 0, add.stderr);
  const list = run("list");
  assert.match(list.stdout, /a@profelis\.com\.tr/);
  assert.match(list.stdout, /admin/);
});

test("invalid role exits 1 with Turkish message", () => {
  const r = run("add", "b@profelis.com.tr", "--role", "boss");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Geçersiz rol/);
});

test("role changes and disable deactivates", () => {
  assert.equal(run("add", "c@profelis.com.tr").status, 0);
  assert.equal(run("role", "c@profelis.com.tr", "lead").status, 0);
  assert.match(run("list").stdout, /c@profelis\.com\.tr\s+lead\s+active/);
  assert.equal(run("disable", "c@profelis.com.tr").status, 0);
  assert.match(run("list").stdout, /c@profelis\.com\.tr\s+lead\s+disabled/);
});

test("unknown email exits 1", () => {
  const r = run("disable", "nobody@profelis.com.tr");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Kullanıcı bulunamadı/);
});

test("add accepts --role before or after the email", () => {
  assert.equal(run("add", "--role", "admin", "d@profelis.com.tr").status, 0);
  assert.equal(run("add", "e@profelis.com.tr", "--role", "admin").status, 0);
  assert.match(run("list").stdout, /d@profelis\.com\.tr\s+admin/);
  assert.match(run("list").stdout, /e@profelis\.com\.tr\s+admin/);
});

test("add without an email fails and creates no user", () => {
  const before = run("list").stdout;
  const r = run("add", "--role", "admin");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /e-posta/i);
  assert.equal(run("list").stdout, before);
  assert.doesNotMatch(before, /--role/);
});
