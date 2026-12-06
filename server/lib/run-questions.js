/**
 * @file run-questions.js
 * @description K6: questions a cockpit-started Claude run asks with AskUserQuestion, held in memory
 *   until the user answers them on the Kararlar or Run page. The run's MCP permission tool
 *   (server/mcp/permission.js) registers a question set and long-polls for the answers.
 * @author Caglar Ulkuderner
 */
const { randomBytes, randomUUID, timingSafeEqual } = require("node:crypto");
const { broadcast } = require("../websocket");

const MAX_TEXT = 4096;
const MAX_QUESTIONS = 4;
const MAX_OPTIONS = 8;
const KEEP_MS = 60 * 60 * 1000;
const keys = new Map(); // runId -> key
const entries = new Map(); // qid -> entry
let selfUrl = null;

const makeErr = (code, message, status = 400) =>
  Object.assign(new Error(message), { code, status });
const cut = (v, n = MAX_TEXT) => (typeof v === "string" ? v.slice(0, n) : "");

function setSelfUrl(url) {
  selfUrl = url;
}
const getSelfUrl = () => selfUrl;

/** A fresh per-run secret the run's MCP tool must present. */
function issueKey(runId) {
  const key = randomBytes(24).toString("hex");
  keys.set(runId, key);
  return key;
}

function checkKey(runId, key) {
  const want = keys.get(runId);
  if (!want || typeof key !== "string" || key.length !== want.length) return false;
  return timingSafeEqual(Buffer.from(key), Buffer.from(want));
}

function settle(e, status) {
  e.status = status;
  e.resolvedAt = new Date().toISOString();
  for (const w of e.waiters) w();
  e.waiters.clear();
  broadcast("run_question", { runId: e.runId, qid: e.qid, status });
}

/** Opens one entry per AskUserQuestion call; a replay of the same tool_use_id returns the open entry. */
function register(runId, { toolUseId, questions, sessionId, cwd }) {
  if (!Array.isArray(questions) || !questions.length || questions.length > MAX_QUESTIONS) {
    throw makeErr("EBADQUESTIONS", "questions must hold 1-4 items");
  }
  const tid = cut(toolUseId, 200);
  for (const e of entries.values()) {
    if (e.runId === runId && tid && e.toolUseId === tid) return e;
  }
  const clean = questions.map((q) => {
    if (!q || typeof q.question !== "string" || !Array.isArray(q.options)) {
      throw makeErr("EBADQUESTIONS", "each question needs text and options");
    }
    return {
      question: cut(q.question),
      header: cut(q.header, 200),
      multiSelect: q.multiSelect === true,
      options: q.options.slice(0, MAX_OPTIONS).map((o) => ({
        label: cut(o && o.label, 500),
        description: cut(o && o.description, 1000),
      })),
    };
  });
  const e = {
    qid: randomUUID(),
    runId,
    toolUseId: tid,
    sessionId: sessionId || null,
    cwd: cwd || null,
    questions: clean,
    answers: clean.map(() => null),
    status: "pending",
    askedAt: new Date().toISOString(),
    resolvedAt: null,
    waiters: new Set(),
  };
  entries.set(e.qid, e);
  broadcast("run_question", { runId, qid: e.qid, status: "pending" });
  return e;
}

/** Records the user's answer to one question; the entry resolves once every question has one. */
function answer(runId, qid, { index, selected, other }) {
  const e = entries.get(qid);
  if (!e || e.runId !== runId) throw makeErr("ENOTFOUND", "question not found", 404);
  if (e.status !== "pending") throw makeErr("ECLOSED", "question is no longer open", 409);
  const q = Number.isInteger(index) ? e.questions[index] : null;
  if (!q) throw makeErr("EBADINDEX", "index is out of range");
  const labels = new Set(q.options.map((o) => o.label));
  const picked = Array.isArray(selected) ? selected : [];
  if (picked.some((s) => typeof s !== "string" || !labels.has(s))) {
    throw makeErr("EBADANSWER", "selected must name the question's options");
  }
  if (!q.multiSelect && picked.length > 1) throw makeErr("EBADANSWER", "pick one option");
  if (typeof other === "string" && other.length > MAX_TEXT) {
    throw makeErr("EBADANSWER", "own answer is too long");
  }
  const own = typeof other === "string" ? other.trim() : "";
  if (!picked.length && !own) throw makeErr("EBADANSWER", "choose an option or write an answer");
  e.answers[index] = { selected: [...new Set(picked)], other: own };
  if (e.answers.every(Boolean)) settle(e, "resolved");
  return e;
}

/** Waits up to ms for the entry to close; resolves with the entry either way. */
function wait(runId, qid, ms) {
  const e = entries.get(qid);
  if (!e || e.runId !== runId) return Promise.resolve(null);
  if (e.status !== "pending") return Promise.resolve(e);
  return new Promise((resolve) => {
    let t = null;
    const done = () => {
      clearTimeout(t);
      e.waiters.delete(done);
      resolve(e);
    };
    t = setTimeout(done, ms);
    if (typeof t.unref === "function") t.unref();
    e.waiters.add(done);
  });
}

/** The `answers` object AskUserQuestion expects, keyed by question text. */
function answersFor(e) {
  const out = {};
  e.questions.forEach((q, i) => {
    const a = e.answers[i];
    if (!a) return;
    const parts = a.other ? [...a.selected, a.other] : a.selected;
    out[q.question] = parts.join(", ");
  });
  return out;
}

/** Called when the run ends: open questions read as cancelled and the key stops working. */
function closeRun(runId) {
  keys.delete(runId);
  for (const e of entries.values()) {
    if (e.runId === runId && e.status === "pending") settle(e, "cancelled");
  }
  // The transcript keeps the record; the in-memory copy only has to outlive the page refresh.
  const t = setTimeout(() => {
    for (const [qid, e] of entries) if (e.runId === runId) entries.delete(qid);
  }, KEEP_MS);
  if (typeof t.unref === "function") t.unref();
}

/** Questions as Kararlar rows; ids match the transcript-derived rows so these can replace them. */
function decisions({ project, workRepo }) {
  const out = [];
  for (const e of entries.values()) {
    const proj = (e.cwd && workRepo(e.cwd)) || e.cwd;
    if (project && proj !== project) continue;
    e.questions.forEach((q, index) => {
      const a = e.answers[index];
      const d = {
        id: `${e.sessionId || e.runId}:${e.toolUseId}:${index}`,
        sessionId: e.sessionId || "",
        project: proj,
        agent: "claude",
        reason: "input_required",
        header: q.header,
        message: q.question,
        options: q.options,
        multiSelect: q.multiSelect,
        askedAt: e.askedAt,
        status: a ? "resolved" : e.status === "pending" ? "pending" : e.status,
        selected: a ? a.selected : [],
        other: !!(a && a.other),
        metadata: { kind: "run-question", runId: e.runId, qid: e.qid, index },
      };
      if (a) {
        d.payload = { answer: q.multiSelect && !a.other ? a.selected : answersFor(e)[q.question] };
        d.resolvedAt = e.resolvedAt || undefined;
      }
      out.push(d);
    });
  }
  return out;
}

function forRun(runId) {
  return [...entries.values()].filter((e) => e.runId === runId).map(publicEntry);
}

function publicEntry(e) {
  const { waiters, ...rest } = e; // eslint-disable-line no-unused-vars
  return rest;
}

function __reset() {
  keys.clear();
  entries.clear();
}

module.exports = {
  setSelfUrl,
  getSelfUrl,
  issueKey,
  checkKey,
  register,
  answer,
  wait,
  answersFor,
  closeRun,
  decisions,
  forRun,
  publicEntry,
  __reset,
};
