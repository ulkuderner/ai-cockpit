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

async function refresh() {
  if (Date.now() - cache.at < TTL_MS) return cache;
  const [ok, owner] = await Promise.all([status.health(), status.probePort(status.PORT)]);
  cache = { at: Date.now(), ok, owner };
  return cache;
}
const cachedHealth = async () => (await refresh()).ok;
const cachedOwner = async () => (await refresh()).owner;

function envFor(agent) {
  if (agent === "claude") return { ANTHROPIC_BASE_URL: PROXY };
  return {};
}

/** Fails closed: routes only to a healthy proxy owned by the cockpit's agent or Headroom.app, never to an unknown listener. */
async function routeEnv(agent, { health = cachedHealth, owner = cachedOwner } = {}) {
  if (!config.read().enabled) return {};
  if (agent !== "claude" && agent !== "codex") return {};
  if (!TRUSTED.has(await owner())) return {};
  return (await health()) ? envFor(agent) : {};
}

module.exports = { PROXY, routeEnv };
