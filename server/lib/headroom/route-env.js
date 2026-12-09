/**
 * @file Per-run routing: env vars that send a cockpit-spawned agent through the Headroom proxy, or {} when it is off or unhealthy.
 * @author Caglar Ulkuderner
 */

const config = require("./config");
const status = require("./status");

const PROXY = `http://127.0.0.1:${status.PORT}`;
const TTL_MS = 10_000;
let cache = { at: 0, ok: false };

async function cachedHealth() {
  if (Date.now() - cache.at < TTL_MS) return cache.ok;
  const ok = await status.health();
  cache = { at: Date.now(), ok };
  return ok;
}

function envFor(agent) {
  if (agent === "claude") return { ANTHROPIC_BASE_URL: PROXY };
  return {};
}

async function routeEnv(agent, { health = cachedHealth } = {}) {
  if (!config.read().enabled) return {};
  if (agent !== "claude" && agent !== "codex") return {};
  return (await health()) ? envFor(agent) : {};
}

module.exports = { PROXY, routeEnv };
