/**
 * @file Tests for the suggestion dismissal and notification store.
 * @author Caglar Ulkuderner
 */
const { test, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const home = fs.mkdtempSync(path.join(os.tmpdir(), "sugg-store-"));
process.env.AI_COCKPIT_HOME = home;
const store = require("../lib/suggestions/store");
const file = path.join(home, "suggestions.json");

after(() => fs.rmSync(home, { recursive: true, force: true }));
beforeEach(() => fs.rmSync(file, { force: true }));

const s = { id: "stale-task:3a", signature: "1" };

test("dismiss persists per id+signature", () => {
  store.dismiss(s, 5);
  assert.equal(store.isDismissed(s), true);
  assert.equal(store.isDismissed({ ...s, signature: "2" }), false);
  delete require.cache[require.resolve("../lib/suggestions/store")];
  assert.equal(require("../lib/suggestions/store").isDismissed(s), true);
  assert.equal(store.history()[0].id, s.id);
  assert.equal(store.history()[0].dismissed_at, 5);
});

test("corrupt file is empty", () => {
  fs.writeFileSync(file, "{not json");
  assert.equal(store.isDismissed(s), false);
  assert.deepEqual(store.history(), []);
  store.dismiss(s);
  assert.equal(store.isDismissed(s), true);
});

test("markNotified is true once per pair", () => {
  assert.equal(store.markNotified("a", "1"), true);
  assert.equal(store.markNotified("a", "1"), false);
  assert.equal(store.markNotified("a", "2"), true);
});

test("history is newest first and both lists are capped", () => {
  for (let i = 0; i < store.MAX_ENTRIES + 20; i++) {
    store.dismiss({ id: `x${i}`, signature: "1" }, i);
    store.markNotified(`x${i}`, "1");
  }
  const h = store.history();
  assert.equal(h.length, store.MAX_ENTRIES);
  assert.equal(h[0].id, `x${store.MAX_ENTRIES + 19}`);
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(raw.notified.length, store.MAX_ENTRIES);
  assert.equal(fs.readdirSync(home).filter((n) => n.endsWith(".tmp")).length, 0);
});
