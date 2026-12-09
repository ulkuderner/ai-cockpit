/**
 * @file local-claude.js
 * @description D2b: run Claude Code on a local Ollama model. Ollama (0.40+) speaks the
 * Anthropic Messages API itself, so the CLI is pointed at it with ANTHROPIC_BASE_URL;
 * no ccr in between. A run whose model id is "ollama:<name>" is a local run.
 */

const os = require("node:os");
const path = require("node:path");
const { discoverOllama, localUrl } = require("./local-models");

const PREFIX = "ollama:";
const DEFAULT_OLLAMA = "http://127.0.0.1:11434";

const isLocalModelId = (model) => typeof model === "string" && model.startsWith(PREFIX);

function fail(message) {
  return Object.assign(new Error(message), { status: 400, code: "ELOCALMODEL" });
}

/**
 * The local Ollama model a run asks for, or null for a normal (cloud) run.
 * Refuses a name that is not pulled on this machine or that runs in Ollama's cloud.
 */
async function resolveLocalModel(model, discover = discoverOllama) {
  if (!isLocalModelId(model)) return null;
  const name = model.slice(PREFIX.length);
  const baseUrl = localUrl(/ollama/i) || DEFAULT_OLLAMA;
  const { running, models } = await discover(baseUrl);
  if (!running) throw fail("Ollama çalışmıyor");
  const hit = models.find((m) => m.name === name);
  if (!hit) throw fail(`Ollama'da yerel model yok: ${name}`);
  if (hit.cloud) throw fail("Bulut Ollama modeli yerel sayılmaz");
  return { name, baseUrl };
}

/**
 * Environment for a local run. A separate config dir keeps the user's plugins, MCP
 * servers and hooks (which may call cloud services) out, and keeps the prompt small
 * enough for a local model. Non-essential traffic (telemetry, update checks) is off.
 */
function localEnv(env, baseUrl) {
  const out = { ...env };
  delete out.ANTHROPIC_API_KEY;
  out.ANTHROPIC_BASE_URL = baseUrl;
  out.ANTHROPIC_AUTH_TOKEN = "ollama";
  out.CLAUDE_CONFIG_DIR =
    process.env.AI_COCKPIT_LOCAL_CLAUDE_DIR ||
    path.join(
      process.env.AI_COCKPIT_HOME || path.join(os.homedir(), ".ai-cockpit"),
      "local-claude"
    );
  out.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";
  return out;
}

/** Model chooser entries for the local Ollama models on this machine (cloud tags left out). */
async function localModelItems(discover = discoverOllama) {
  const { running, models } = await discover(localUrl(/ollama/i) || DEFAULT_OLLAMA);
  if (!running) return [];
  return models
    .filter((m) => !m.cloud && !m.embedding)
    .map((m) => ({
      id: PREFIX + m.name,
      label: `${m.name} (yerel, Ollama)`,
      hint: "Bu makinede çalışır; istek buluta gitmez",
      local: true,
    }));
}

module.exports = { PREFIX, isLocalModelId, resolveLocalModel, localEnv, localModelItems };
