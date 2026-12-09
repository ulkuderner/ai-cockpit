/**
 * @file Per-run routing: env vars that send a cockpit-spawned agent through the Headroom proxy, or {} when it is off or unhealthy.
 * @author Caglar Ulkuderner
 */

const config = require("./config");
const status = require("./status");

const PROXY = `http://127.0.0.1:${status.PORT}`;
const TTL_MS = 10_000;
const TRUSTED = new Set(["cockpit", "headroom-app"]);
let cache = { at: 0, ok: false, owner: "free" };

async function refresh({ force = false } = {}) {
  if (!force && Date.now() - cache.at < TTL_MS) return cache;
  const [ok, owner] = await Promise.all([status.health(), status.probePort(status.PORT)]);
  cache = { at: Date.now(), ok, owner };
  return cache;
}
const cachedHealth = async () => (await refresh()).ok;
const cachedOwner = async () => (await refresh()).owner;

// A project tag (/p/<name>) gives exact per-run savings; only our own Python proxy is known to strip it.
function baseFor(owner, project) {
  if (!project || owner !== "cockpit") return PROXY;
  return `${PROXY}/p/${encodeURIComponent(project)}`;
}
function envFor(agent, base = PROXY) {
  if (agent === "claude") return { ANTHROPIC_BASE_URL: base };
  return {};
}
const argsFor = (agent, base = PROXY) =>
  agent === "codex" ? ["-c", `openai_base_url="${base}/v1"`] : [];
const DIRECT = Object.freeze({ routed: false, env: {}, args: [] });

/**
 * Sync form for spawners. Fails closed: a probe older than the TTL means direct (and a background refresh);
 * `warm()` keeps the probe fresh while the cockpit runs.
 */
function routing(agent, { project } = {}) {
  if (Date.now() - cache.at >= TTL_MS) {
    refresh().catch(() => {});
    return DIRECT;
  }
  if (agent !== "claude" && agent !== "codex") return DIRECT;
  if (!config.read().enabled || !cache.ok || !TRUSTED.has(cache.owner)) return DIRECT;
  const base = baseFor(cache.owner, project);
  return { routed: true, env: envFor(agent, base), args: argsFor(agent, base) };
}

let timer = null;
/** Probe now and keep re-probing a little faster than the TTL so routing() stays fresh. */
function warm() {
  if (!timer) {
    timer = setInterval(() => refresh({ force: true }).catch(() => {}), TTL_MS / 2);
    timer.unref();
  }
  return refresh({ force: true });
}

/** Fails closed: routes only to a healthy proxy owned by the cockpit's agent or Headroom.app, never to an unknown listener. */
async function routeEnv(agent, { health = cachedHealth, owner = cachedOwner } = {}) {
  if (!config.read().enabled) return {};
  if (agent !== "claude" && agent !== "codex") return {};
  if (!TRUSTED.has(await owner())) return {};
  return (await health()) ? envFor(agent) : {};
}

/** Test seam: pin the cached probe result. */
function _setState({ ok, owner, at = Number.MAX_SAFE_INTEGER }) {
  cache = { at, ok, owner };
}

module.exports = { PROXY, routeEnv, routing, warm, _setState };
