/**
 * @file ccam routing commands: show the model-routing config with local model status, and the per-link outcome summary.
 * @author Caglar Ulkuderner
 */

"use strict";

const { c, table, printJson } = require("../lib/ui");
const { isJson } = require("../lib/runtime");
const { get } = require("../lib/http");
const { run, listGroup } = require("../lib/framework");

const GROUP = "Routing:";
const SERVER_ONLY = "routing data lives on the server";

async function showConfig() {
  const data = await get("/api/models/routing");
  if (isJson()) return printJson(data);
  const { config: cfg, local } = data;
  console.log(`${c.bold("Chain:")} ${cfg.default_chain.join(" -> ")}`);
  console.log(
    `${c.bold("Local model:")} ${local.local_model || "-"} ${
      local.available ? c.green("available") : c.dim("unavailable")
    }`
  );
  console.log(`${c.bold("Max handoffs:")} ${cfg.max_handoffs}`);
  console.log(`${c.bold("Loop:")} ${JSON.stringify(cfg.loop)}`);
  if (cfg.rules.length)
    table(
      ["Rule", "Project", "Run kind", "Chain"],
      cfg.rules.map((r) => [r.id, r.project || "-", r.run_kind || "-", r.chain.join(" -> ")])
    );
}

async function showOutcomes() {
  const data = await get("/api/routing/outcomes");
  if (isJson()) return printJson(data);
  const pct = (v) => `${Math.round((v || 0) * 100)}%`;
  table(
    ["Link", "Runs", "Completed", "Loop", "Avg ms"],
    (data.items || []).map((i) => [
      i.link,
      i.runs,
      pct(i.completed_rate),
      pct(i.loop_rate),
      Math.round(i.avg_ms || 0),
    ])
  );
}

function register(program) {
  const routing = listGroup(program, "routing", {
    group: GROUP,
    description: "Model routing: show config and local status (default); outcomes",
    handler: showConfig,
    serverOnly: SERVER_ONLY,
  });
  routing
    .command("outcomes")
    .description("Per-link completion and loop rates")
    .action(run(showOutcomes, { serverOnly: SERVER_ONLY }));
}

module.exports = { register };
