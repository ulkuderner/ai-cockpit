/**
 * @file Persistent record of dismissed suggestion cards and already-notified ones (suggestions.json).
 * @author Caglar Ulkuderner
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const MAX_ENTRIES = 500;

const file = () =>
  path.join(
    process.env.AI_COCKPIT_HOME || path.join(os.homedir(), ".ai-cockpit"),
    "suggestions.json"
  );

/** Missing or corrupt file counts as empty. */
function read() {
  try {
    const j = JSON.parse(fs.readFileSync(file(), "utf8"));
    return {
      dismissed: Array.isArray(j.dismissed) ? j.dismissed : [],
      notified: Array.isArray(j.notified) ? j.notified : [],
    };
  } catch {
    return { dismissed: [], notified: [] };
  }
}

/** Atomic write; each list keeps only its newest MAX_ENTRIES so the file cannot grow without bound. */
function write(data) {
  const f = file();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(
    tmp,
    JSON.stringify({
      dismissed: data.dismissed.slice(-MAX_ENTRIES),
      notified: data.notified.slice(-MAX_ENTRIES),
    })
  );
  fs.renameSync(tmp, f);
}

const same = (e, id, signature) => e.id === id && e.signature === signature;

function dismiss(s, now = Date.now()) {
  const d = read();
  if (!d.dismissed.some((e) => same(e, s.id, s.signature))) {
    d.dismissed.push({ id: s.id, signature: s.signature, dismissed_at: now });
    write(d);
  }
}

function isDismissed(s) {
  return read().dismissed.some((e) => same(e, s.id, s.signature));
}

/** Newest first. */
function history() {
  return read().dismissed.slice().reverse();
}

/** True the first time an id+signature pair is seen, false afterwards. */
function markNotified(id, signature) {
  const d = read();
  if (d.notified.some((e) => same(e, id, signature))) return false;
  d.notified.push({ id, signature, at: Date.now() });
  write(d);
  return true;
}

module.exports = { dismiss, isDismissed, history, markNotified, MAX_ENTRIES };
