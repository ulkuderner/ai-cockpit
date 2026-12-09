/**
 * @file attention.js
 * @description OpenAPI fragment for the cross-session "waiting on you" queue endpoint.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

const obj = { type: "object", additionalProperties: true };
const ok = { description: "OK", content: { "application/json": { schema: obj } } };

const paths = {
  "/api/agents/attention": {
    get: {
      tags: ["Agents"],
      operationId: "getAgentAttention",
      summary: "Agents waiting on the user",
      description:
        "Cross-session queue: agents blocked on input (the same `awaiting_input_since` / `awaiting_reason` flag behind the Waiting overlay, ignored once the agent is completed or failed) plus agents that failed within the last `hours` (1..168, default 24). Items: id, session_id, session_name, name, type, kind (`awaiting` | `error`), reason, since; newest first, at most 100.",
      parameters: [
        { name: "hours", in: "query", required: false, schema: { type: "integer" } },
        { name: "sources", in: "query", required: false, schema: { type: "string" } },
      ],
      responses: { 200: ok },
    },
  },
};

module.exports = { tags: [], schemas: {}, paths };
