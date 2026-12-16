/**
 * @file OpenAPI fragment for model routing: /api/models/routing (config) and /api/routing/outcomes (per-link results).
 * @author Caglar Ulkuderner
 */

const tags = [
  {
    name: "Routing",
    description: "Automatic model routing: link chains, loop thresholds and per-link outcomes.",
  },
];

const obj = { type: "object", additionalProperties: true };
const json = (description) => ({ description, content: { "application/json": { schema: obj } } });

const paths = {
  "/api/models/routing": {
    get: {
      tags: ["Routing"],
      operationId: "getRoutingConfig",
      summary: "Routing config and local model status",
      description:
        "Returns `{ config, local }`. `config` is the stored routing config merged over the defaults (local_model, default_chain, rules, loop thresholds, max_handoffs). `local` is `{ local_model, available }`; `available` is true only when Ollama runs and the model is pulled. Requires `ayar:yaz`.",
      responses: { 200: json("{ config, local }") },
    },
    put: {
      tags: ["Routing"],
      operationId: "putRoutingConfig",
      summary: "Replace the routing config",
      description:
        "Validates and stores the full routing config and returns it. Chain links look like `ollama:@local` or `claude:sonnet`; `max_handoffs` is 1-10; loop thresholds are positive integers. Same-origin guarded. Requires `ayar:yaz`. Errors are `{ error: { code, message } }`.",
      requestBody: { required: true, content: { "application/json": { schema: obj } } },
      responses: {
        200: json("The stored config"),
        400: json("Invalid config"),
        403: json("Cross-origin request or missing permission"),
      },
    },
  },
  "/api/routing/outcomes": {
    get: {
      tags: ["Routing"],
      operationId: "listRoutingOutcomes",
      summary: "Per-link routing outcomes",
      description:
        "Returns `{ items: [{ link, runs, completed_rate, loop_rate, avg_ms }] }`, `unavailable` links excluded, limited to the caller's visible projects. Requires `veri:oku`.",
      responses: { 200: json("{ items }") },
    },
  },
};

module.exports = { tags, schemas: {}, paths };
