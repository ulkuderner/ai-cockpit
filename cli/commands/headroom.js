/**
 * @file ccam headroom commands: the local Headroom token-compression proxy (status, start/stop, global routing, savings, learn, addons). Every write that changes files outside the cockpit or installs software needs --yes.
 * @author Caglar Ulkuderner
 */

"use strict";

const { c, printJson } = require("../lib/ui");
const { isJson, CliError } = require("../lib/runtime");
const { get, post, enc } = require("../lib/http");
const { run } = require("../lib/framework");

const GROUP = "Headroom:";
const SERVER_ONLY = "Headroom is managed by the dashboard server";

const needYes = (opts, what) => {
  if (!opts.yes) throw new CliError(`${what} requires --yes.`, { code: "CONFIRMATION_REQUIRED" });
};
const out = (data, line) => (isJson() || !line ? printJson(data) : console.log(line(data)));

function register(program) {
  const hr = program
    .command("headroom")
    .helpGroup(GROUP)
    .description("Local Headroom token-compression proxy");

  hr.command("status")
    .description("Proxy owner, health, engine and global routing state")
    .action(
      run(
        async () =>
          out(
            await get("/api/headroom/status"),
            (s) =>
              `port 6767: ${s.port6767}  healthy: ${s.healthy ? c.green("yes") : c.red("no")}  routing: ${s.globalRouting}`
          ),
        { serverOnly: SERVER_ONLY }
      )
    );

  hr.command("start")
    .description("Start the proxy's launchd agent (first start writes the agent file: --yes)")
    .option("-y, --yes", "confirm writing the launchd agent file")
    .action(
      run(
        async ({ opts }) => out(await post("/api/headroom/start", { confirm: Boolean(opts.yes) })),
        {
          serverOnly: SERVER_ONLY,
        }
      )
    );

  hr.command("stop")
    .description("Stop the cockpit's proxy agent")
    .action(
      run(async () => out(await post("/api/headroom/stop", {})), { serverOnly: SERVER_ONLY })
    );

  hr.command("routing")
    .description(
      "Route interactive Claude Code / Codex sessions through the proxy (on needs --yes)"
    )
    .argument("<state>", "on | off")
    .option("-y, --yes", "confirm editing ~/.claude/settings.json and ~/.codex/config.toml")
    .action(
      run(
        async ({ args, opts }) => {
          if (args[0] !== "on" && args[0] !== "off")
            throw new CliError("routing takes on or off.", { code: "BAD_ARGUMENT" });
          if (args[0] === "on") needYes(opts, "headroom routing on");
          out(
            await post("/api/headroom/routing", {
              on: args[0] === "on",
              ...(args[0] === "on" ? { confirm: true } : {}),
            })
          );
        },
        { serverOnly: SERVER_ONLY }
      )
    );

  hr.command("savings")
    .description("Savings totals, by agent and by project")
    .option("--range <range>", "7d | 30d | 90d", "30d")
    .action(
      run(async ({ opts }) => out(await get(`/api/headroom/savings?range=${enc(opts.range)}`)), {
        serverOnly: SERVER_ONLY,
      })
    );

  hr.command("learn")
    .description("Dry-run headroom learn for a project (writes nothing)")
    .argument("<project>", "absolute project path")
    .action(
      run(async ({ args }) => out(await post("/api/headroom/learn", { project: args[0] })), {
        serverOnly: SERVER_ONLY,
      })
    );

  hr.command("addons")
    .description("Addon state; --install <id> --yes installs one")
    .option("--install <id>", "addon id to install")
    .option("-y, --yes", "confirm the install")
    .action(
      run(
        async ({ opts }) => {
          if (!opts.install) return out(await get("/api/headroom/addons"));
          needYes(opts, "headroom addons --install");
          out(await post(`/api/headroom/addons/${enc(opts.install)}/install`, { confirm: true }));
        },
        { serverOnly: SERVER_ONLY }
      )
    );
}

module.exports = { register };
