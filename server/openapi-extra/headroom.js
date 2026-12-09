/**
 * @file OpenAPI fragment for /api/headroom/*: the local Headroom token-compression proxy (status, start/stop, config, global routing, savings, activity, audit, learn, addons).
 * @author Caglar Ulkuderner
 */

const tags = [
  {
    name: "Headroom",
    description:
      "Local Headroom token-compression proxy on 127.0.0.1:6767: lifecycle, routing of cockpit runs and (opt-in) interactive sessions, savings, learnings and addons. Writes that touch files outside the cockpit or install software need `confirm: true` and answer 428 with what they would change otherwise.",
  },
];

const obj = { type: "object", additionalProperties: true };
const json = (description, schema = obj) => ({
  description,
  content: { "application/json": { schema } },
});
const confirmBody = (props = {}) => ({
  required: false,
  content: {
    "application/json": {
      schema: { type: "object", properties: { confirm: { type: "boolean" }, ...props } },
    },
  },
});
const needsConfirm = json("Consent needed; the body lists what would be written or run");
const op = (operationId, summary, description, extra = {}) => ({
  tags: ["Headroom"],
  operationId,
  summary,
  description,
  responses: { 200: json("OK"), ...(extra.responses || {}) },
  ...(extra.requestBody ? { requestBody: extra.requestBody } : {}),
  ...(extra.parameters ? { parameters: extra.parameters } : {}),
});

const paths = {
  "/api/headroom/status": {
    get: op(
      "getHeadroomStatus",
      "Proxy status",
      "Engine path/version, owner of port 6767 (free, cockpit, headroom-app, other), health, legacy 8787 proxy, global routing state and plan, agent file, settings."
    ),
  },
  "/api/headroom/start": {
    post: op(
      "startHeadroom",
      "Start the proxy agent",
      "Writes the launchd agent on first start (needs confirm) and bootstraps it.",
      {
        requestBody: confirmBody(),
        responses: {
          409: json("Port 6767 is taken"),
          412: json("Engine missing"),
          428: needsConfirm,
        },
      }
    ),
  },
  "/api/headroom/stop": {
    post: op("stopHeadroom", "Stop the proxy agent", "Boots out the cockpit's launchd agent."),
  },
  "/api/headroom/uninstall": {
    post: op(
      "uninstallHeadroom",
      "Remove the proxy agent",
      "Stops the agent and deletes its plist."
    ),
  },
  "/api/headroom/config": {
    get: op(
      "getHeadroomConfig",
      "Headroom settings",
      "enabled, autoStart, globalRouting, learnAfterFlow, learnModel, python."
    ),
    patch: op(
      "patchHeadroomConfig",
      "Change Headroom settings",
      "Unknown keys or wrong types answer 400.",
      {
        requestBody: { content: { "application/json": { schema: obj } } },
        responses: { 400: json("Bad key or type") },
      }
    ),
  },
  "/api/headroom/routing": {
    post: op(
      "setHeadroomRouting",
      "Global routing on/off",
      "on: adds env.ANTHROPIC_BASE_URL to ~/.claude/settings.json and a fenced openai_base_url block to ~/.codex/config.toml, with backups; refuses a foreign value (409), a dead or untrusted proxy (412). off: removes only what the cockpit added.",
      {
        requestBody: confirmBody({ on: { type: "boolean" } }),
        responses: {
          409: json("Another base URL is set"),
          412: json("Proxy down or untrusted"),
          428: needsConfirm,
        },
      }
    ),
  },
  "/api/headroom/savings": {
    get: op(
      "getHeadroomSavings",
      "Savings",
      "Totals, breakdown by source, by agent, by project, and daily gains for the range.",
      {
        parameters: [
          { name: "range", in: "query", schema: { type: "string", enum: ["7d", "30d", "90d"] } },
        ],
      }
    ),
  },
  "/api/headroom/activity": {
    get: op(
      "getHeadroomActivity",
      "Recent compressed requests",
      "Numbers only: time, provider, model, tokens before/after, saved, cache hit, transforms."
    ),
  },
  "/api/headroom/audit-reads": {
    get: op(
      "getHeadroomAuditReads",
      "Read audit",
      "Runs `headroom audit-reads --format json`; returns numeric fields only."
    ),
  },
  "/api/headroom/output-savings": {
    get: op(
      "getHeadroomOutputSavings",
      "Output savings",
      "Text report of `headroom output-savings`."
    ),
  },
  "/api/headroom/learn": {
    post: op(
      "headroomLearnDryRun",
      "Learn dry run",
      "Runs `headroom learn --project <main repo>` without --apply and stores the recommendations as a suggestion.",
      {
        requestBody: {
          content: {
            "application/json": {
              schema: { type: "object", properties: { project: { type: "string" } } },
            },
          },
        },
        responses: { 400: json("Not an existing absolute directory") },
      }
    ),
  },
  "/api/headroom/learn/apply": {
    post: op(
      "headroomLearnApply",
      "Write learned recommendations",
      "Writes exactly the stored recommendations into a fenced section of <project>/CLAUDE.local.md. Needs confirm and the suggestion's signature.",
      {
        requestBody: confirmBody({ project: { type: "string" }, signature: { type: "string" } }),
        responses: {
          404: json("Nothing to apply"),
          409: json("Recommendations changed or target not a regular file"),
          428: needsConfirm,
        },
      }
    ),
  },
  "/api/headroom/addons": {
    get: op(
      "listHeadroomAddons",
      "Addons",
      "Each addon's install state and the commands an install would run, plus the headroom MCP and rtk hook state."
    ),
  },
  "/api/headroom/addons/{id}/install": {
    post: op(
      "installHeadroomAddon",
      "Install an addon",
      "Runs the addon's documented install commands without a shell, only with confirm.",
      {
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        requestBody: confirmBody(),
        responses: { 404: json("Unknown addon"), 428: needsConfirm, 502: json("A command failed") },
      }
    ),
  },
};

module.exports = { tags, schemas: {}, paths };
