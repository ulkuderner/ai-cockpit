/**
 * @file ag-ui.js
 * @description K5: reads the interrupt lifecycle out of AG-UI event streams and turns it into Decisions.
 *   RUN_FINISHED with outcome "interrupt" opens one record per interrupt; RUN_STARTED whose input
 *   carries resume[] closes them. Message and tool events are not stored.
 * @author Caglar Ulkuderner
 */
const { workRepo } = require("./plan");

const MAX_EVENTS = 500;
const TEXT = 4096;
const JSON_MAX = 16384;

const str = (v, max = TEXT) => (typeof v === "string" && v ? v.slice(0, max) : null);
// Stored only if small enough to show; an oversized schema or payload is dropped, never cut mid-JSON.
const json = (v) => {
  if (v === undefined || v === null) return null;
  const s = JSON.stringify(v);
  return s.length <= JSON_MAX ? s : null;
};
const at = (ev) =>
  new Date(Number.isSafeInteger(ev.timestamp) ? ev.timestamp : Date.now()).toISOString();

/** Applies a batch; returns counts. Throws an Error with `.status` 400 on a malformed body. */
function ingest(db, body, { sameProjectOnly = false } = {}) {
  const bad = (m) => Object.assign(new Error(m), { status: 400 });
  if (!body || typeof body !== "object") throw bad("gövde JSON nesnesi olmalı");
  const { cwd, events } = body;
  if (!Array.isArray(events)) throw bad("events bir dizi olmalı");
  if (events.length > MAX_EVENTS) throw bad(`en çok ${MAX_EVENTS} olay`);
  const project = typeof cwd === "string" && cwd ? workRepo(cwd) || cwd : null;
  const open = db.prepare(
    `INSERT OR IGNORE INTO ag_ui_interrupts
       (thread_id, interrupt_id, run_id, project, reason, message, tool_call_id,
        response_schema, metadata, asked_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  // Only an open record changes: a replayed resume cannot rewrite an answer already recorded.
  const close = db.prepare(
    `UPDATE ag_ui_interrupts SET status = ?, payload = ?, resolved_at = ?
     WHERE thread_id = ? AND interrupt_id = ? AND status = 'pending'
       ${sameProjectOnly ? "AND project = ?" : ""}`
  );
  let opened = 0;
  let closed = 0;
  db.transaction(() => {
    for (const ev of events) {
      if (!ev || typeof ev !== "object") continue;
      const thread = str(ev.threadId, 256);
      if (!thread) continue;
      if (ev.type === "RUN_FINISHED" && ev.outcome && ev.outcome.type === "interrupt") {
        for (const it of Array.isArray(ev.outcome.interrupts) ? ev.outcome.interrupts : []) {
          const id = it && str(it.id, 256);
          const reason = it && str(it.reason, 64);
          if (!id || !reason) continue;
          opened += open.run(
            thread,
            id,
            str(ev.runId, 256),
            project,
            reason,
            str(it.message),
            str(it.toolCallId, 256),
            it.responseSchema && typeof it.responseSchema === "object"
              ? json(it.responseSchema)
              : null,
            json(it.metadata),
            at(ev),
            str(it.expiresAt, 64)
          ).changes;
        }
      } else if (ev.type === "RUN_STARTED" && ev.input && Array.isArray(ev.input.resume)) {
        for (const r of ev.input.resume) {
          const id = r && str(r.interruptId, 256);
          if (!id || !["resolved", "cancelled"].includes(r.status)) continue;
          const payload = r.status === "resolved" ? json(r.payload) : null;
          const args = [r.status, payload, at(ev), thread, id];
          closed += close.run(...args, ...(sameProjectOnly ? [project] : [])).changes;
        }
      }
    }
  })();
  return { opened, closed };
}

// A string answer, or the labels of an object/array answer; anything else is shown as JSON.
function answerOf(payload) {
  if (payload === null || payload === undefined) return undefined;
  if (typeof payload === "string") return payload;
  if (Array.isArray(payload) && payload.every((v) => typeof v === "string")) return payload;
  return JSON.stringify(payload);
}

/** Interrupts as Decisions (`agent: "ag-ui"`), optionally for one project. */
function agUiDecisions(db, { project } = {}) {
  const rows = db
    .prepare(`SELECT * FROM ag_ui_interrupts ${project ? "WHERE project = ?" : ""}`)
    .all(...(project ? [project] : []));
  const now = Date.now();
  return rows.map((r) => {
    const schema = r.response_schema ? JSON.parse(r.response_schema) : null;
    const choices = Array.isArray(schema?.enum)
      ? schema.enum
      : Array.isArray(schema?.items?.enum)
        ? schema.items.enum
        : null;
    const payload = r.payload ? JSON.parse(r.payload) : undefined;
    const answer = answerOf(payload);
    const expired = r.status === "pending" && r.expires_at && Date.parse(r.expires_at) < now;
    const selected = [answer].flat().filter((v) => typeof v === "string");
    return {
      id: `ag-ui:${r.thread_id}:${r.interrupt_id}`,
      sessionId: "",
      project: r.project,
      agent: "ag-ui",
      reason: r.reason,
      message: r.message || r.reason,
      options: choices ? choices.map((c) => ({ label: String(c) })) : undefined,
      multiSelect: schema?.type === "array" || undefined,
      askedAt: r.asked_at,
      status: expired ? "cancelled" : r.status,
      selected: choices ? selected.filter((v) => choices.map(String).includes(v)) : [],
      other: Boolean(choices && selected.some((v) => !choices.map(String).includes(v))),
      payload: answer === undefined ? undefined : { answer },
      resolvedAt: r.resolved_at || undefined,
      metadata: {
        kind: "ag-ui",
        threadId: r.thread_id,
        runId: r.run_id,
        toolCallId: r.tool_call_id,
      },
    };
  });
}

module.exports = { ingest, agUiDecisions, MAX_EVENTS };
