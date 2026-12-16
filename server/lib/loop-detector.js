/**
 * @file Loop detector for model routing: flags repeated tool calls, repeated errors and token burn without file changes; includes a Claude stream-json envelope adapter. Pure, never throws.
 * @author Caglar Ulkuderner
 */

const crypto = require("crypto");

const DEFAULT_THRESHOLDS = {
  repeat_window: 10,
  repeat_count: 3,
  error_repeat: 3,
  idle_minutes: 15,
  idle_tokens: 200000,
};

const FILE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const ID_MAP_MAX = 50;

const sortKeys = (v) =>
  Array.isArray(v)
    ? v.map(sortKeys)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, sortKeys(v[k])])
        )
      : v;

/** Stable 16-hex digest of an input object, independent of key order. */
function inputKey(input) {
  let json;
  try {
    json = JSON.stringify(sortKeys(input)) ?? "undefined";
  } catch {
    json = String(input);
  }
  return crypto.createHash("sha1").update(json).digest("hex").slice(0, 16);
}

function createDetector(thresholds, { readOnly = false, now = Date.now } = {}) {
  const th = { ...DEFAULT_THRESHOLDS, ...(thresholds || {}) };
  let window = [];
  let lastError = null;
  let errorCount = 0;
  let bucket = [];

  function push(ev) {
    try {
      if (!ev || typeof ev !== "object") return null;
      if (ev.fileChanged) {
        bucket = [];
        window = [];
      }
      if (ev.tool) {
        window.push({ tool: ev.tool, inputKey: ev.inputKey });
        if (window.length > th.repeat_window) window.shift();
        const hits = window.filter((w) => w.tool === ev.tool && w.inputKey === ev.inputKey).length;
        if (hits >= th.repeat_count) {
          window = [];
          return {
            reason: "repeat",
            detail:
              `${ev.tool} ${String(ev.inputPreview ?? ev.inputKey ?? "").slice(0, 120)}`.slice(
                0,
                200
              ),
          };
        }
      }
      if (ev.error) {
        errorCount = ev.error === lastError ? errorCount + 1 : 1;
        lastError = ev.error;
        if (errorCount >= th.error_repeat) {
          errorCount = 0;
          return { reason: "error", detail: String(ev.error).slice(0, 200) };
        }
      }
      if (!readOnly && ev.tokens > 0) {
        const t = now();
        bucket.push([t, ev.tokens]);
        bucket = bucket.filter(([bt]) => t - bt <= th.idle_minutes * 60000);
        const sum = bucket.reduce((a, [, n]) => a + n, 0);
        if (sum >= th.idle_tokens) {
          bucket = [];
          return {
            reason: "idle",
            detail: `${sum} tokens in ${th.idle_minutes} min without file change`,
          };
        }
      }
    } catch (e) {
      console.warn("loop-detector:", e.message);
    }
    return null;
  }

  return { push };
}

const textOf = (c) =>
  typeof c === "string"
    ? c
    : Array.isArray(c)
      ? c.map((b) => (b && typeof b.text === "string" ? b.text : "")).join(" ")
      : "";

const preview = (i) => {
  try {
    return (JSON.stringify(i) ?? "").slice(0, 120);
  } catch {
    return "";
  }
};

const tokenEvent = (u) => {
  const inputTokens = Number(u?.input_tokens) || 0;
  const outputTokens = Number(u?.output_tokens) || 0;
  return { tokens: inputTokens + outputTokens, inputTokens, outputTokens };
};

/** Claude stream-json envelope -> ToolEvent[]; pass one `state` object per run. Tokens come from assistant usage only. Unknown or malformed input yields []. */
function toolEventsFromClaudeEnvelope(env, state = {}) {
  const out = [];
  try {
    if (!env || typeof env !== "object") return out;
    const toolNames = state.toolNames || (state.toolNames = new Map()); // id -> tool name, capped
    const content = env.message && env.message.content;
    if (env.type === "assistant" && Array.isArray(content)) {
      for (const b of content) {
        if (b && b.type === "tool_use" && b.name) {
          if (b.id) {
            toolNames.set(b.id, b.name);
            if (toolNames.size > ID_MAP_MAX) toolNames.delete(toolNames.keys().next().value);
          }
          out.push({ tool: b.name, inputKey: inputKey(b.input), inputPreview: preview(b.input) });
        }
      }
      // Split assistant envelopes repeat one message's usage: count each message.id once.
      const id = env.message.id;
      if (!id || id !== state.lastMsgId) {
        if (id) state.lastMsgId = id;
        const t = tokenEvent(env.message.usage);
        if (t.tokens > 0) out.push(t);
      }
    } else if (env.type === "user" && Array.isArray(content)) {
      for (const b of content) {
        if (!b || b.type !== "tool_result") continue;
        if (b.is_error) out.push({ error: textOf(b.content).slice(0, 200) || "tool error" });
        else if (FILE_TOOLS.has(toolNames.get(b.tool_use_id))) out.push({ fileChanged: true });
      }
    }
  } catch (e) {
    console.warn("loop-detector:", e.message);
    return [];
  }
  return out;
}

module.exports = {
  createDetector,
  toolEventsFromClaudeEnvelope,
  inputKey,
  preview,
  DEFAULT_THRESHOLDS,
};
