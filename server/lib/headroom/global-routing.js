/**
 * @file Global routing: points interactive Claude Code and Codex sessions at the local Headroom proxy, with a backup before every edit, fenced/recorded changes, exact undo, and a revert when the proxy stays down.
 * @author Caglar Ulkuderner
 */

const fs = require("fs");
const path = require("path");
const { getClaudeHome } = require("../claude-home");
const { getCodexHome } = require("../codex-home");
const config = require("./config");
const { PROXY } = require("./route-env");

const CODEX_URL = `${PROXY}/v1`;
const FENCE_START = "# >>> ai-cockpit:headroom >>>";
const FENCE_END = "# <<< ai-cockpit:headroom <<<";
const BLOCK = `${FENCE_START}\nopenai_base_url = "${CODEX_URL}"\n${FENCE_END}\n`;
const FAILS_TO_REVERT = 3;

const settingsFile = () => path.join(getClaudeHome(), "settings.json");
const tomlFile = () => path.join(getCodexHome(), "config.toml");
const sideFile = () => path.join(config.home(), "headroom-routing.json");

const err = (status, message, body) => Object.assign(new Error(message), { status, body });
const readText = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8") : null);

function readSide() {
  try {
    return JSON.parse(fs.readFileSync(sideFile(), "utf8"));
  } catch {
    return {};
  }
}
function writeSide(d) {
  fs.mkdirSync(config.home(), { recursive: true });
  fs.writeFileSync(sideFile(), JSON.stringify(d), { mode: 0o600 });
}

/** Backup (`<file>.ai-cockpit-<ISO>.bak`) then atomic replace, keeping the file's mode. */
function backupAndWrite(file, content) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  let mode = 0o600;
  if (fs.existsSync(file)) {
    fs.copyFileSync(file, `${file}.ai-cockpit-${stamp}.bak`);
    mode = fs.statSync(file).mode & 0o777;
  }
  const tmp = `${file}.ai-cockpit-tmp`;
  fs.writeFileSync(tmp, content, { mode });
  fs.renameSync(tmp, file);
}

// Each target reports: "absent" (nothing set), "ours"/"proxy" (already 6767), or "foreign" with the current value.
function claudeTarget() {
  const text = readText(settingsFile());
  let json = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    return { file: settingsFile(), kind: "foreign", current: "settings.json okunamadı" };
  }
  const v = json?.env?.ANTHROPIC_BASE_URL;
  if (v == null) return { file: settingsFile(), kind: "absent", json };
  return { file: settingsFile(), kind: v === PROXY ? "proxy" : "foreign", current: v, json };
}
function codexTarget() {
  if (!fs.existsSync(getCodexHome())) return null;
  const text = readText(tomlFile()) ?? "";
  if (text.includes(FENCE_START)) return { file: tomlFile(), kind: "proxy", text };
  // Only the top level counts (before the first [table]); any quoting, so we never add a duplicate key.
  const top = text.split(/^\s*\[/m)[0];
  const m = top.match(/^\s*openai_base_url\s*=\s*(.*?)\s*$/m);
  if (!m) return { file: tomlFile(), kind: "absent", text };
  const value = m[1].replace(/^(["'])(.*)\1$/, "$2");
  return {
    file: tomlFile(),
    kind: value === CODEX_URL ? "proxy" : "foreign",
    current: value,
    text,
  };
}
const targets = () => [claudeTarget(), codexTarget()].filter(Boolean);
/** True when ~/.claude/settings.json env already sends Claude Code to the proxy (ours or Headroom.app's). */
const claudeSettingsRouted = () => claudeTarget().kind === "proxy";

function state() {
  const t = targets();
  if (t.some((x) => x.kind === "foreign")) return "foreign";
  if (t.some((x) => x.kind === "proxy")) return "on";
  return "off";
}

function plan() {
  const t = targets();
  const conflict = t.find((x) => x.kind === "foreign");
  return {
    writes: t
      .filter((x) => x.kind === "absent")
      .map((x) =>
        x.file === settingsFile()
          ? { file: x.file, change: `env.ANTHROPIC_BASE_URL = ${PROXY}` }
          : { file: x.file, change: `openai_base_url = "${CODEX_URL}" (${FENCE_START})` }
      ),
    conflict: conflict ? { file: conflict.file, current: conflict.current } : null,
  };
}

// Only the cockpit's own proxy or the code-signed Headroom.app may receive every session's API traffic.
const TRUSTED = new Set(["cockpit", "headroom-app"]);
const portOwner = () => {
  const status = require("./status");
  return status.probePort(status.PORT);
};

async function enable({ confirm, health = require("./status").health, owner = portOwner } = {}) {
  const p = plan();
  if (p.conflict) throw err(409, "başka bir adres ayarlı", { reason: "conflict", ...p.conflict });
  if (confirm !== true) throw err(428, "onay gerekli", { needsConfirm: true, writes: p.writes });
  if (!(await health())) throw err(412, "vekil yanıt vermiyor", { reason: "proxy-down" });
  if (!TRUSTED.has(await owner()))
    throw err(412, "6767 güvenilir değil", { reason: "untrusted-owner" });
  const side = readSide();
  for (const t of targets()) {
    if (t.kind !== "absent") continue;
    if (t.file === settingsFile()) {
      const json = t.json;
      side.claudeEnvCreated = json.env == null;
      json.env = { ...(json.env || {}), ANTHROPIC_BASE_URL: PROXY };
      backupAndWrite(t.file, `${JSON.stringify(json, null, 2)}\n`);
      side.claude = true;
    } else {
      backupAndWrite(t.file, BLOCK + t.text);
      side.codex = true;
    }
    // Record each edit as soon as it lands, so a later failure still leaves disable() a way back.
    writeSide({ ...side, enabledAt: new Date().toISOString() });
  }
  config.write({ globalRouting: true });
  return { state: state() };
}

/** Undo only what enable() recorded; values set by others (e.g. Headroom.app) stay. */
async function disable() {
  const side = readSide();
  if (side.claude) {
    const t = claudeTarget();
    if (t.kind === "proxy") {
      const json = t.json;
      delete json.env.ANTHROPIC_BASE_URL;
      if (side.claudeEnvCreated && Object.keys(json.env).length === 0) delete json.env;
      backupAndWrite(t.file, `${JSON.stringify(json, null, 2)}\n`);
    }
  }
  if (side.codex) {
    const text = readText(tomlFile());
    if (text && text.includes(BLOCK)) backupAndWrite(tomlFile(), text.replace(BLOCK, ""));
  }
  writeSide({ lastEvent: side.lastEvent });
  config.write({ globalRouting: false });
  return { state: state() };
}

const lastEvent = () => readSide().lastEvent ?? null;

/** One watchdog step: after FAILS_TO_REVERT failed checks in a row, undo our routing so clients go direct. */
function watchdogTick({ health = require("./status").health, owner = portOwner } = {}) {
  let fails = 0;
  return async () => {
    const side = readSide();
    if (!side.claude && !side.codex) return (fails = 0);
    const who = await owner();
    const up = await health();
    if (TRUSTED.has(who) && up) return (fails = 0);
    fails += 1;
    // Fail closed: only a trusted owner that is down, or a port that is free AND silent (proxy
    // restarting under launchd), counts toward the limit. Anything else answering reverts at once.
    const restarting = TRUSTED.has(who) || (who === "free" && !up);
    if (restarting && fails < FAILS_TO_REVERT) return fails;
    await disable();
    writeSide({
      ...readSide(),
      lastEvent: { type: "headroom_routing_reverted", at: new Date().toISOString() },
    });
    console.warn("[headroom] headroom_routing_reverted: proxy down, global routing undone");
    return (fails = 0);
  };
}

let timer = null;
function startWatchdog(intervalMs = 60_000) {
  if (timer) return;
  const tick = watchdogTick();
  timer = setInterval(() => tick().catch(() => {}), intervalMs);
  timer.unref();
}

module.exports = {
  plan,
  enable,
  disable,
  state,
  lastEvent,
  watchdogTick,
  startWatchdog,
  claudeSettingsRouted,
};
