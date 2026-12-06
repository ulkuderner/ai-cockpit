/**
 * @file Claude Code Router integration without ever running ccr: install preview, status, config generation and request log summaries.
 * @author Caglar Ulkuderner
 */

const { execFile } = require("child_process");
const fs = require("fs");
const net = require("net");
const os = require("os");
const path = require("path");
const { routeAllowed } = require("./repo-label");

const PACKAGE = "@musistudio/claude-code-router";
const INSTALL_COMMAND = ["npm", "install", "-g", PACKAGE];
const GATEWAY = { host: "127.0.0.1", port: 3456 };

function ccrDir() {
  if (process.env.CCR_HOME) return process.env.CCR_HOME;
  if (process.platform === "win32" && process.env.APPDATA)
    return path.join(process.env.APPDATA, "claude-code-router");
  return path.join(os.homedir(), ".claude-code-router");
}

/** Finds the ccr binary on PATH and reads the version from its package.json. Nothing is executed. */
function installPreview() {
  const names = process.platform === "win32" ? ["ccr.cmd", "ccr.exe", "ccr"] : ["ccr"];
  let bin = null;
  for (const dir of (process.env.PATH || "").split(path.delimiter).filter(Boolean)) {
    bin = names.map((n) => path.join(dir, n)).find((f) => fs.existsSync(f));
    if (bin) break;
  }
  let version = null;
  if (bin) {
    try {
      let dir = path.dirname(fs.realpathSync(bin));
      for (let i = 0; i < 8; i++, dir = path.dirname(dir)) {
        const file = path.join(dir, "package.json");
        if (!fs.existsSync(file)) continue;
        const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
        if (pkg.name === PACKAGE) {
          version = typeof pkg.version === "string" ? pkg.version : null;
          break;
        }
      }
    } catch {}
  }
  return { command: INSTALL_COMMAND, installed: !!bin, version };
}

const defaultExec = (file, args) =>
  new Promise((resolve, reject) =>
    execFile(file, args, { timeout: 300000 }, (err, stdout, stderr) =>
      err
        ? reject(Object.assign(err, { output: `${stdout}${stderr}` }))
        : resolve(`${stdout}${stderr}`)
    )
  );

/** Runs the fixed install argv; the route requires an explicit confirmation first. */
async function installRun({ exec = defaultExec } = {}) {
  try {
    return { ok: true, output: String(await exec(INSTALL_COMMAND[0], INSTALL_COMMAND.slice(1))) };
  } catch (err) {
    return { ok: false, output: String(err.output || err.message) };
  }
}

function probe(host, port, timeoutMs = 1000) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    const done = (up) => {
      s.destroy();
      resolve(up);
    };
    s.setTimeout(timeoutMs, () => done(false));
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
  });
}

async function status({ port = GATEWAY.port } = {}) {
  const dir = ccrDir();
  const { installed, version } = installPreview();
  return {
    installed,
    version,
    gateway: { host: GATEWAY.host, port, up: await probe(GATEWAY.host, port) },
    hasSqlite: fs.existsSync(path.join(dir, "config.sqlite")),
    dir,
  };
}

/**
 * Key values are never read: api_key accounts become "$ENV_NAME" references, and `env` only tells
 * whether the variable is defined. `redacted` equals `config` because it holds no secret.
 */
function buildConfig({ accounts = [], local = {}, label = "local-only", env = process.env } = {}) {
  const Providers = [];
  const skipped = [];
  const warnings = [];
  for (const a of accounts) {
    if (a.type === "subscription") {
      skipped.push({ id: a.id, reason: "abonelik belirteci geçitten geçmez" });
    } else if (a.type === "api_key") {
      if (!routeAllowed(label, { kind: "cloud" })) {
        skipped.push({ id: a.id, reason: "yalnız yerel etiket" });
        continue;
      }
      if (env[a.key_env] === undefined) warnings.push({ id: a.id, reason: "key_env tanımsız" });
      Providers.push({
        name: a.provider,
        api_base_url: a.base_url || "",
        api_key: `$${a.key_env}`,
        models: [],
        type: "openai_chat_completions",
        enabled: true,
      });
    }
  }
  const ollama = (local.ollama?.models || []).filter((m) => !m.cloud).map((m) => m.name);
  if (local.ollama?.running && ollama.length)
    Providers.push({
      name: "ollama",
      api_base_url: "http://127.0.0.1:11434/v1",
      api_key: "ollama",
      models: ollama,
      type: "openai_chat_completions",
      enabled: true,
    });
  const lm = (local.lmstudio?.models || []).map((m) => m.id);
  if (local.lmstudio?.running && lm.length)
    Providers.push({
      name: "lmstudio",
      api_base_url: "http://127.0.0.1:1234/v1",
      api_key: "lm-studio",
      models: lm,
      type: "openai_chat_completions",
      enabled: true,
    });
  const config = { HOST: GATEWAY.host, PORT: GATEWAY.port, APIKEY: "", Providers };
  return { config, redacted: config, skipped, warnings };
}

/** ccr 3.x keeps its live config in config.sqlite; config.json only seeds an empty install. */
function writeConfig(built) {
  const dir = ccrDir();
  const file = path.join(dir, "config.json");
  if (fs.existsSync(path.join(dir, "config.sqlite")))
    return { written: false, reason: "sqlite-exists", path: file };
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(built.config, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
  return { written: true, path: file };
}

module.exports = { ccrDir, installPreview, installRun, status, buildConfig, writeConfig };
