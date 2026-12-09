/**
 * @file Headroom settings for the cockpit, kept in their own JSON file under the cockpit home.
 * @author Caglar Ulkuderner
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const DEFAULTS = Object.freeze({
  enabled: true,
  autoStart: true,
  globalRouting: false,
  learnAfterFlow: true,
  learnModel: null,
  python: null,
});
const TYPES = {
  enabled: "boolean",
  autoStart: "boolean",
  globalRouting: "boolean",
  learnAfterFlow: "boolean",
  learnModel: "string?",
  python: "string?",
};
const APP_PYTHON = path.join(
  os.homedir(),
  "Library",
  "Application Support",
  "Headroom",
  "headroom",
  "runtime",
  "venv",
  "bin",
  "python3"
);

function home() {
  return process.env.AI_COCKPIT_HOME || path.join(os.homedir(), ".ai-cockpit");
}
const file = () => path.join(home(), "headroom.json");

function read() {
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(file(), "utf8"));
  } catch {
    /* missing or unreadable: defaults */
  }
  const out = { ...DEFAULTS };
  for (const k of Object.keys(DEFAULTS)) if (valid(k, saved[k])) out[k] = saved[k];
  return out;
}

function valid(key, value) {
  const t = TYPES[key];
  if (!t || value === undefined) return false;
  if (t.endsWith("?")) return value === null || (typeof value === "string" && value.trim() !== "");
  return typeof value === t;
}

function write(patch) {
  for (const [k, v] of Object.entries(patch || {})) {
    if (!(k in DEFAULTS)) throw new Error(`bilinmeyen headroom ayarı: ${k}`);
    if (!valid(k, v)) throw new Error(`geçersiz headroom ayarı: ${k}`);
  }
  const next = { ...read(), ...patch };
  fs.mkdirSync(home(), { recursive: true });
  const tmp = `${file()}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file());
  return next;
}

function pythonPath(cfg) {
  return cfg.python || process.env.HEADROOM_PYTHON || APP_PYTHON;
}

module.exports = { DEFAULTS, home, read, write, pythonPath };
