/**
 * @file memory-map-route.test.js
 * @description Route tests for the read-only memory map: GET /api/memory-map lists the instruction and
 * memory files agents load (~/.claude/CLAUDE.md, CLAUDE.md / CLAUDE.local.md / AGENTS.md in session
 * cwds, ~/.claude/projects/<p>/memory/*.md) with size, frontmatter name/description and how often the
 * Read tool read them. Never sends file bodies, never leaves the home dir, caps the file count.
 * @author Caglar Ulkuderner
 */

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const express = require("express");

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "memory-map-route-")));
const home = path.join(root, "home");
const outside = path.join(root, "outside");
process.env.HOME = home;
process.env.CLAUDE_HOME = path.join(home, ".claude");
process.env.DASHBOARD_CODEX_HOME = path.join(root, "codex");
process.env.DASHBOARD_DATA_DIR = path.join(root, "data");
process.env.DASHBOARD_DB_PATH = path.join(root, "test.db");
process.env.AI_COCKPIT_HOME = path.join(root, "cockpit");
const { db } = require("../db");
const memoryMap = require("../lib/memory-map");
const router = require("../routes/memory-map");

const proj = path.join(home, "work", "app");
const enc = (p) => p.replace(/[/.]/g, "-");
const memDir = path.join(home, ".claude", "projects", enc(proj), "memory");
const SECRET = "BODY-SECRET-never-sent";

const write = (p, body) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body);
};

let server;
let base;

before(async () => {
  write(path.join(home, ".claude", "CLAUDE.md"), `# global\n${SECRET}\n`);
  write(path.join(proj, "CLAUDE.md"), `# app\n${SECRET}\n`);
  write(path.join(proj, "CLAUDE.local.md"), "local\n");
  write(path.join(proj, "AGENTS.md"), "agents\n");
  write(
    path.join(memDir, "notes.md"),
    `---\nname: Deploy notes\ndescription: How staging is updated\ntype: project\n---\n${SECRET}\n`
  );
  write(path.join(memDir, "MEMORY.md"), `- [notes](notes.md)\n${SECRET}\n`);
  // A symlink pointing outside home and a cwd outside home are both ignored.
  write(path.join(outside, "leak.md"), `${SECRET}\n`);
  fs.symlinkSync(path.join(outside, "leak.md"), path.join(memDir, "leak.md"));
  write(path.join(outside, "CLAUDE.md"), `${SECRET}\n`);

  const ins = db.prepare("INSERT INTO sessions (id, cwd) VALUES (?, ?)");
  ins.run("s1", proj);
  ins.run("s2", outside);
  const ev = db.prepare(
    `INSERT INTO events (session_id, event_type, tool_name, data, created_at)
     VALUES (?, 'PreToolUse', 'Read', ?, ?)`
  );
  const read = (file) => JSON.stringify({ tool_input: { file_path: file } });
  const now = Date.now();
  const at = (minAgo) =>
    new Date(now - minAgo * 60000).toISOString().replace("T", " ").slice(0, 19);
  ev.run("s1", read(path.join(proj, "CLAUDE.md")), at(30));
  ev.run("s1", read(path.join(proj, "CLAUDE.md")), at(10));
  ev.run("s1", read(path.join(proj, "CLAUDE.md")), at(20));
  ev.run("s1", read(path.join(memDir, "notes.md")), at(5));

  const app = express();
  app.use("/api/memory-map", router);
  await new Promise((r) => (server = app.listen(0, "127.0.0.1", r)));
  base = `http://127.0.0.1:${server.address().port}/api/memory-map`;
});

after(() => {
  server.close();
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const get = async (q = "") => {
  const res = await fetch(base + q);
  assert.equal(res.status, 200);
  const text = await res.text();
  return { body: JSON.parse(text), text };
};

test("lists global, project and memory files with size, reads and last read", async () => {
  const { body } = await get();
  const byPath = Object.fromEntries(body.files.map((f) => [f.path, f]));

  const g = byPath[path.join(home, ".claude", "CLAUDE.md")];
  assert.equal(g.source, "global");
  assert.equal(g.reads, 0);
  assert.equal(g.last_read_at, null);

  const c = byPath[path.join(proj, "CLAUDE.md")];
  assert.equal(c.source, "project");
  assert.equal(c.project, "app");
  assert.equal(c.reads, 3);
  assert.equal(c.bytes, Buffer.byteLength(`# app\n${SECRET}\n`));
  assert.equal(c.tokens, Math.round(c.bytes / 4));
  assert.ok(c.last_read_at, "has a last read time");

  assert.ok(byPath[path.join(proj, "CLAUDE.local.md")]);
  assert.ok(byPath[path.join(proj, "AGENTS.md")]);

  const n = byPath[path.join(memDir, "notes.md")];
  assert.equal(n.source, "memory");
  assert.equal(n.project, "app");
  assert.equal(n.reads, 1);
  assert.equal(n.name, "Deploy notes");
  assert.equal(n.description, "How staging is updated");
  assert.ok(byPath[path.join(memDir, "MEMORY.md")]);
  assert.equal(body.truncated, false);
});

test("never sends file bodies and never leaves the home dir", async () => {
  const { body, text } = await get();
  assert.ok(!text.includes(SECRET), "no file content in the response");
  assert.ok(!text.includes(outside), "nothing outside home");
  assert.ok(!body.files.some((f) => f.path.endsWith("leak.md")), "outside symlink skipped");
});

test("caps the file count", () => {
  const r = memoryMap.scan(db, { maxFiles: 2 });
  assert.equal(r.files.length, 2);
  assert.equal(r.truncated, true);
});

test("the days cutoff compares ISO timestamps correctly at the boundary", () => {
  const file = path.join(proj, "AGENTS.md");
  const cutoffDay = new Date(Date.now() - 86400e3).toISOString().slice(0, 10);
  // Same calendar day as the cutoff but earlier: outside a 1-day window.
  const early = `${cutoffDay}T00:00:00.000Z`;
  const recent = new Date(Date.now() - 60000).toISOString();
  const ev = db.prepare(
    `INSERT INTO events (session_id, event_type, tool_name, data, created_at)
     VALUES ('s1', 'PreToolUse', 'Read', ?, ?)`
  );
  ev.run(JSON.stringify({ tool_input: { file_path: file } }), early);
  ev.run(JSON.stringify({ tool_input: { file_path: file } }), recent);
  const f = memoryMap.scan(db, { days: 1 }).files.find((x) => x.path === file);
  assert.equal(f.reads, 1);
  assert.equal(f.last_read_at, recent);
});
