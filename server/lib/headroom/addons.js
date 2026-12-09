/**
 * @file Token-saving addons Headroom.app offered: detection (PATH, Claude MCP servers, Claude plugins, rtk hook) and install only after consent, using each tool's own documented install path; commands run without a shell.
 * @author Caglar Ulkuderner
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");
const { getClaudeHome } = require("../claude-home");

const plugin = (id, name, repo) => ({
  id,
  name,
  source: `https://github.com/${repo}`,
  detect: { plugin: `${id}@${id}` },
  commands: [
    ["claude", "plugin", "marketplace", "add", repo],
    ["claude", "plugin", "install", `${id}@${id}`],
  ],
});

const ADDONS = [
  {
    id: "rtk",
    name: "RTK",
    source: "https://github.com/rtk-ai/rtk",
    detect: { bin: "rtk" },
    commands: [["brew", "install", "rtk"]],
  },
  {
    id: "markitdown",
    name: "MarkItDown",
    source: "https://github.com/microsoft/markitdown",
    detect: { bin: "markitdown" },
    commands: [["uv", "tool", "install", "markitdown[all]"]],
  },
  {
    id: "serena",
    name: "Serena",
    source: "https://github.com/oraios/serena",
    detect: { mcp: "serena" },
    commands: [
      ["uv", "tool", "install", "-p", "3.13", "serena-agent"],
      // Same launch arguments Headroom.app registers for Claude Code.
      [
        "claude",
        "mcp",
        "add",
        "-s",
        "user",
        "serena",
        "--",
        "serena",
        "start-mcp-server",
        "--project-from-cwd",
        "--context",
        "claude-code",
        "--open-web-dashboard",
        "False",
      ],
    ],
  },
  {
    id: "codebase-memory",
    name: "Codebase Memory",
    source: "https://github.com/DeusData/codebase-memory-mcp",
    detect: { mcp: "codebase-memory" },
    commands: [
      ["npm", "install", "-g", "codebase-memory-mcp"],
      ["codebase-memory-mcp", "install"],
    ],
  },
  {
    id: "context7",
    name: "Context7",
    source: "https://github.com/upstash/context7",
    detect: { mcp: "context7" },
    commands: [
      [
        "claude",
        "mcp",
        "add",
        "-s",
        "user",
        "--transport",
        "http",
        "context7",
        "https://mcp.context7.com/mcp",
      ],
    ],
  },
  plugin("ponytail", "Ponytail", "DietrichGebert/ponytail"),
  plugin("caveman", "Caveman", "JuliusBrussee/caveman"),
  plugin("chisle", "Chisle", "JayPokale/Chisle"),
];

const readJson = (f) => {
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch {
    return {};
  }
};

const run = (cmd, args, timeout) =>
  new Promise((resolve, reject) =>
    execFile(cmd, args, { timeout, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) =>
      err ? reject(err) : resolve(String(stdout))
    )
  );

const DEFAULT_ENV = {
  which: (cmd) =>
    run("/usr/bin/which", [cmd], 3000).then(
      (s) => s.trim() || null,
      () => null
    ),
  claudeJson: () => readJson(path.join(os.homedir(), ".claude.json")),
  plugins: () => readJson(path.join(getClaudeHome(), "plugins", "installed_plugins.json")),
  settings: () => readJson(path.join(getClaudeHome(), "settings.json")),
};

/** { addons: [{ id, name, source, installed, commands }], mcpHeadroom, rtkHook } */
async function list(env = DEFAULT_ENV) {
  const mcp = env.claudeJson().mcpServers || {};
  const installedPlugins = env.plugins().plugins || {};
  const hooks = env.settings().hooks?.PreToolUse || [];
  const out = [];
  for (const a of ADDONS) {
    let installed = false;
    if (a.detect.bin) installed = Boolean(await env.which(a.detect.bin));
    if (a.detect.mcp) installed = Object.hasOwn(mcp, a.detect.mcp);
    if (a.detect.plugin) installed = Object.hasOwn(installedPlugins, a.detect.plugin);
    out.push({ id: a.id, name: a.name, source: a.source, installed, commands: a.commands });
  }
  return {
    addons: out,
    mcpHeadroom: Object.hasOwn(mcp, "headroom"),
    rtkHook: hooks.some((h) =>
      (h.hooks || []).some((x) => /\brtk\b/.test(String(x.command || "")))
    ),
  };
}

const defaultExec = ([cmd, ...args]) => run(cmd, args, 10 * 60_000);

/** Runs the addon's commands in order, only with confirm; nothing is downloaded before that. */
async function install(id, { confirm, execImpl = defaultExec } = {}) {
  const a = ADDONS.find((x) => x.id === id);
  if (!a) throw Object.assign(new Error("bilinmeyen eklenti"), { status: 404 });
  if (confirm !== true) {
    throw Object.assign(new Error("onay gerekli"), {
      status: 428,
      body: { needsConfirm: true, commands: a.commands, source: a.source },
    });
  }
  for (const c of a.commands) {
    try {
      await execImpl(c);
    } catch {
      throw Object.assign(new Error("kurulum başarısız"), {
        status: 502,
        body: { error: { code: "EINSTALL", message: `${c.join(" ")} başarısız` } },
      });
    }
  }
  return { installed: true };
}

module.exports = { list, install, ADDONS };
