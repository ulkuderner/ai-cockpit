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
  const ollama = (local.ollama?.models || [])
    .filter((m) => !m.cloud && !m.embedding)
    .map((m) => m.name);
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

// Output field -> candidate column names, first match wins. Body, request, response and error
// columns are deliberately absent: only names listed here are ever selected.
const LOG_COLUMNS = {
  at: ["request_time", "created_at", "timestamp", "time", "ts"],
  provider: ["resolved_provider", "provider"],
  model: ["resolved_model", "model"],
  status: ["status_code", "status"],
  duration_ms: ["duration_ms", "latency_ms", "duration"],
  input_tokens: ["input_tokens", "prompt_tokens"],
  output_tokens: ["output_tokens", "completion_tokens"],
  cost_usd: ["cost_usd", "estimated_cost", "cost"],
};
const quote = (name) => `"${String(name).replace(/"/g, '""')}"`;

/** Summary rows from ccr's request log, opened read-only. Never throws, never returns bodies. */
function readRequestLogs({ limit = 200 } = {}) {
  const file = path.join(ccrDir(), "app-data", "request-logs.sqlite");
  const empty = (note) => ({ items: [], note });
  if (!fs.existsSync(file)) return empty("no-log-file");
  let db;
  try {
    const Database = require("../compat-sqlite");
    db = new Database(file, { readonly: true, fileMustExist: true });
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((t) => t.name);
    let best = null;
    for (const table of tables) {
      const cols = new Set(
        db
          .prepare(`PRAGMA table_info(${quote(table)})`)
          .all()
          .map((c) => c.name)
      );
      const picked = Object.entries(LOG_COLUMNS)
        .map(([field, names]) => [field, names.find((n) => cols.has(n))])
        .filter(([, col]) => col);
      if (picked.length > (best?.picked.length || 0)) best = { table, picked };
    }
    if (!best) return empty("unknown-schema");
    const at = best.picked.find(([f]) => f === "at");
    const sql =
      `SELECT ${best.picked.map(([f, c]) => `${quote(c)} AS ${quote(f)}`).join(", ")} ` +
      `FROM ${quote(best.table)}${at ? ` ORDER BY ${quote(at[1])} DESC` : ""} LIMIT ?`;
    const n = Math.min(Math.max(Math.trunc(Number(limit)) || 200, 1), 1000);
    const items = db
      .prepare(sql)
      .all(n)
      .map((row) => {
        const out = {};
        for (const f of Object.keys(LOG_COLUMNS)) out[f] = row[f] ?? null;
        return out;
      });
    return { items, note: null };
  } catch {
    return empty("unreadable");
  } finally {
    try {
      db?.close();
    } catch {}
  }
}

module.exports = {
  ccrDir,
  installPreview,
  installRun,
  status,
  buildConfig,
  writeConfig,
  readRequestLogs,
};
