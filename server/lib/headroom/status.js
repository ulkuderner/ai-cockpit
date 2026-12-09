/**
 * @file Headroom status probe: engine presence, who holds port 6767, proxy health, legacy 8787 proxy; never throws.
 * @author Caglar Ulkuderner
 */

const fs = require("fs");
const { execFile } = require("child_process");
const config = require("./config");

const PORT = 6767;
const LEGACY_PORT = 8787;
const LABEL = "net.ai-cockpit.headroom";
const STATS_URL = `http://127.0.0.1:${PORT}/stats`;

function run(cmd, args, timeout = 3000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout }, (err, stdout) => resolve(err ? null : String(stdout)));
  });
}

/** True only for a JSON answer shaped like Headroom's /stats. */
async function health({ fetchImpl = fetch, timeoutMs = 1500 } = {}) {
  try {
    const res = await fetchImpl(STATS_URL, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return false;
    const body = await res.json();
    return !!body && typeof body === "object" && typeof body.summary === "object";
  } catch {
    return false;
  }
}

/** Pid of the cockpit's own launchd agent, or null. */
async function agentPid() {
  const out = await run("launchctl", ["list", LABEL]);
  const m = out && out.match(/"PID"\s*=\s*(\d+)/);
  return m ? Number(m[1]) : null;
}

// Headroom.app's Developer ID signature (bundle id + team id), checked on the running process, not on a path.
const APP_REQUIREMENT =
  'anchor apple generic and identifier "com.extraheadroom.headroom" and certificate leaf[subject.OU] = "ZA6LNF9PF9"';

/** Pure: who listens. Trusted only if every listener is the cockpit's agent, or every one is a verified Headroom.app. */
function classifyOwner(pids, mine, appSigned) {
  if (!pids.length) return "free";
  if (mine && pids.every((p) => p === mine)) return "cockpit";
  if (appSigned) return "headroom-app";
  return "other";
}

async function signedAsHeadroomApp(pid) {
  const out = await new Promise((resolve) =>
    execFile(
      "codesign",
      ["--verify", `-R=${APP_REQUIREMENT}`, String(pid)],
      { timeout: 5000 },
      (err) => resolve(!err)
    )
  );
  return out;
}

/** "free" | "cockpit" | "headroom-app" | "other" for a loopback TCP port. */
async function probePort(port) {
  const out = await run("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"]);
  const pids = [...new Set((out || "").split("\n").filter(Boolean).map(Number))];
  if (!pids.length) return "free";
  const mine = port === PORT ? await agentPid() : null;
  if (mine && pids.every((p) => p === mine)) return "cockpit";
  const signed = (await Promise.all(pids.map(signedAsHeadroomApp))).every(Boolean);
  return classifyOwner(pids, mine, signed);
}

let versionCache = null;
async function engineVersion(python) {
  if (versionCache?.python === python) return versionCache.version;
  const out = await run(python, ["-P", "-m", "headroom.cli", "--version"], 15000);
  const m = out && out.match(/(\d+\.\d+\.\d+)/);
  versionCache = { python, version: m ? m[1] : null };
  return versionCache.version;
}

function globalRoutingState() {
  try {
    return require("./global-routing").state();
  } catch {
    return "off";
  }
}

async function get({
  exists = fs.existsSync,
  version = engineVersion,
  fetchImpl = fetch,
  probePort: probe = probePort,
} = {}) {
  const python = config.pythonPath(config.read());
  const found = exists(python);
  const [v, port6767, legacy, healthy] = await Promise.all([
    found ? version(python) : null,
    probe(PORT),
    probe(LEGACY_PORT),
    health({ fetchImpl }),
  ]);
  return {
    // A python whose headroom CLI does not run is no engine: starting it would only crash-loop under launchd.
    engine: { path: python, version: v, present: found && v != null },
    port6767,
    healthy,
    legacy8787: legacy !== "free",
    globalRouting: globalRoutingState(),
  };
}

module.exports = {
  PORT,
  LABEL,
  STATS_URL,
  get,
  health,
  probePort,
  classifyOwner,
  APP_REQUIREMENT,
  agentPid,
  run,
};
