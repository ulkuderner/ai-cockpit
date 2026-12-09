/**
 * @file agent-lanes.js
 * @description OpenAPI fragment for the agent time lanes and tool latency endpoints.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

const obj = { type: "object", additionalProperties: true };
const ok = { description: "OK", content: { "application/json": { schema: obj } } };

const paths = {
  "/api/sessions/{id}/lanes": {
    get: {
      tags: ["Sessions"],
      operationId: "getSessionLanes",
      summary: "Agent time lanes",
      description:
        "One lane per agent (start/end in epoch ms, depth, status, event count, error/warn markers), a parallelism step function (`parallelism`, `maxParallel`), idle gaps of 60 s or more, and per-tool latency (`latency`: count, last, min, max, p95 in ms, recent samples).",
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      responses: { 200: ok, 404: { description: "Session not found" } },
    },
  },
  "/api/analytics/tool-latency": {
    get: {
      tags: ["Analytics"],
      operationId: "getToolLatency",
      summary: "Tool latency across sessions",
      description:
        "PreToolUse -> PostToolUse latency per tool over the last `hours` (1..168, default 24): count, last, min, max, p95 in ms and up to 40 recent samples.",
      parameters: [
        { name: "hours", in: "query", required: false, schema: { type: "integer" } },
        { name: "sources", in: "query", required: false, schema: { type: "string" } },
      ],
      responses: { 200: ok },
    },
  },
};

module.exports = { tags: [], schemas: {}, paths };
