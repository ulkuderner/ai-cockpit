/**
 * @file Discovery of locally running Ollama and LM Studio models; loopback only, never throws.
 * @author Caglar Ulkuderner
 */

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

async function getJson(baseUrl, pathname, timeoutMs) {
  const u = new URL(pathname, baseUrl);
  if (!LOOPBACK.has(u.hostname)) throw new Error("not loopback");
  // redirect: "error" so a local service cannot bounce the request to another host.
  const res = await fetch(u, { signal: AbortSignal.timeout(timeoutMs), redirect: "error" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function discoverOllama(baseUrl = "http://127.0.0.1:11434", timeoutMs = 2000) {
  try {
    const tags = await getJson(baseUrl, "/api/tags", timeoutMs);
    // /api/ps is best effort: tags alone still means Ollama is running.
    const ps = await getJson(baseUrl, "/api/ps", timeoutMs).catch(() => ({}));
    const running = new Map((ps.models || []).map((m) => [m.name, m]));
    const models = (tags.models || []).map((m) => {
      const p = running.get(m.name);
      return {
        name: m.name,
        size: m.size ?? null,
        parameter_size: m.details?.parameter_size ?? null,
        quantization: m.details?.quantization_level ?? null,
        // ":cloud" / "-cloud" tags run in the cloud, not on this machine.
        cloud: /[:-]cloud$/.test(m.name),
        // Embedding models (nomic-embed-text, *-bert) cannot chat; agents must not be offered them.
        embedding: /embed/i.test(m.name) || /bert/i.test(m.details?.family || ""),
        loaded: !!p,
        size_vram: p?.size_vram ?? null,
        expires_at: p?.expires_at ?? null,
        context_length: p?.context_length ?? null,
      };
    });
    return { running: true, models };
  } catch {
    return { running: false, models: [] };
  }
}

async function discoverLmStudio(baseUrl = "http://127.0.0.1:1234", timeoutMs = 2000) {
  try {
    const list = await getJson(baseUrl, "/v1/models", timeoutMs);
    // /api/v0/models carries a per-model `state` when available; otherwise loaded stays null.
    const v0 = await getJson(baseUrl, "/api/v0/models", timeoutMs).catch(() => ({}));
    const states = new Map((v0.data || []).filter((m) => m.state).map((m) => [m.id, m.state]));
    const models = (list.data || []).map((m) => ({
      id: m.id,
      loaded: states.has(m.id) ? states.get(m.id) === "loaded" : null,
    }));
    return { running: true, jit_all_listed: true, models };
  } catch {
    return { running: false, jit_all_listed: true, models: [] };
  }
}

/** Base URL of a local account whose provider matches re (from the model registry), else undefined. */
function localUrl(re) {
  try {
    return require("./model-registry")
      .listAccounts()
      .find((a) => a.type === "local" && a.base_url && re.test(a.provider))?.base_url;
  } catch {
    return undefined;
  }
}

async function discoverAll() {
  const [ollama, lmstudio] = await Promise.all([
    discoverOllama(localUrl(/ollama/i)),
    discoverLmStudio(localUrl(/lm.?studio/i)),
  ]);
  return { ollama, lmstudio };
}

module.exports = { discoverOllama, discoverLmStudio, discoverAll, localUrl };
