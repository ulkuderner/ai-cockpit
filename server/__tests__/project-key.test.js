const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { projectKey, normalizeRemote } = require("../lib/project-key");

test("normalizeRemote", () => {
  assert.equal(normalizeRemote("git@github.com:Owner/Repo.git"), "github.com/Owner/Repo");
  assert.equal(normalizeRemote("github.com:a/b.git"), "github.com/a/b");
  assert.equal(normalizeRemote("https://GitHub.com/owner/repo/"), "github.com/owner/repo");
  assert.equal(
    normalizeRemote("ssh://git@git.profelis.com.tr:2222/grup/alt/proje.git"),
    "git.profelis.com.tr/grup/alt/proje"
  );
  assert.equal(
    normalizeRemote("https://u:tok@git.profelis.com.tr/a/b.git"),
    "git.profelis.com.tr/a/b"
  );
  assert.equal(normalizeRemote("not a url"), null);
});

test("projectKey", () => {
  assert.equal(projectKey({ remoteUrl: null, cwd: null }), null);
  assert.equal(projectKey({ remoteUrl: "git@github.com:o/r.git", cwd: "/nope" }), "github.com/o/r");
  assert.equal(projectKey({ cwd: path.join(os.tmpdir(), "yok-" + Date.now()) }), null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pk-"));
  try {
    assert.match(projectKey({ cwd: dir, machine: "mac1" }), /^yerel:mac1:/);
    assert.equal(projectKey({ cwd: dir, machine: "mac1" }), `yerel:mac1:${fs.realpathSync(dir)}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
