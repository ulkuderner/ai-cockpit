#!/usr/bin/env node
/**
 * @file permission.js
 * @description K6: a dependency-free stdio MCP server that Claude Code uses as its
 *   --permission-prompt-tool for cockpit-started runs. AskUserQuestion is sent to the cockpit and
 *   answered by the user there; every other permission request is denied, as plain `claude -p` does.
 *   Reads COCKPIT_URL, COCKPIT_RUN_ID, COCKPIT_RUN_KEY and optional COCKPIT_HOOK_TOKEN from its env.
 * @author Caglar Ulkuderner
 */
const URL_BASE = process.env.COCKPIT_URL;
const RUN_ID = process.env.COCKPIT_RUN_ID;
const DEADLINE_MS = parseInt(process.env.COCKPIT_ASK_TIMEOUT_MS, 10) || 30 * 60 * 1000;
const POLL_MS = 25_000;

const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");
const text = (obj) => ({ content: [{ type: "text", text: JSON.stringify(obj) }] });
const deny = (message) => text({ behavior: "deny", message });

function headers() {
  const h = {
    "content-type": "application/json",
    "x-cockpit-run-key": process.env.COCKPIT_RUN_KEY,
  };
  if (process.env.COCKPIT_HOOK_TOKEN) h["x-ccam-hook-token"] = process.env.COCKPIT_HOOK_TOKEN;
  return h;
}

async function api(pathname, init = {}) {
  const res = await fetch(`${URL_BASE}/api/hooks/run-questions/${RUN_ID}${pathname}`, {
    ...init,
    headers: headers(),
    signal: AbortSignal.timeout(POLL_MS + 10_000),
  });
  if (!res.ok) throw Object.assign(new Error(`kokpit ${res.status}`), { status: res.status });
  return res.json();
}

async function ask({ input, tool_use_id }) {
  const { qid } = await api("", {
    method: "POST",
    body: JSON.stringify({ tool_use_id, questions: input && input.questions }),
  });
  const end = Date.now() + DEADLINE_MS;
  while (Date.now() < end) {
    let r;
    try {
      r = await api(`/${qid}?wait=${Math.min(POLL_MS, end - Date.now())}`);
    } catch (err) {
      // The run ended between registering and polling: its key (401) or question (404) is gone for good.
      if (err.status === 401 || err.status === 404) return deny("Soru kokpitte iptal edildi.");
      await new Promise((ok) => setTimeout(ok, 2000)); // cockpit restarting: keep waiting until the deadline
      continue;
    }
    if (r.status === "resolved")
      return text({ behavior: "allow", updatedInput: { ...input, answers: r.answers } });
    if (r.status === "cancelled") return deny("Soru kokpitte iptal edildi.");
  }
  return deny("Kullanıcı kokpitte cevap vermedi.");
}

async function handle(m) {
  if (m.method === "initialize") {
    return send({
      jsonrpc: "2.0",
      id: m.id,
      result: {
        protocolVersion: (m.params && m.params.protocolVersion) || "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "cockpit", version: "1" },
      },
    });
  }
  if (m.method === "tools/list") {
    return send({
      jsonrpc: "2.0",
      id: m.id,
      result: {
        tools: [
          {
            name: "ask",
            description:
              "Kokpit izin aracı: AskUserQuestion sorularını kullanıcıya kokpitte sorar.",
            inputSchema: {
              type: "object",
              properties: {
                tool_name: { type: "string" },
                input: { type: "object" },
                tool_use_id: { type: "string" },
              },
              required: ["tool_name", "input"],
            },
          },
        ],
      },
    });
  }
  if (m.method === "tools/call") {
    const args = (m.params && m.params.arguments) || {};
    let result;
    if (args.tool_name !== "AskUserQuestion") {
      result = deny(
        `${args.tool_name || "Bu araç"} için izin yok (kokpit yalnız soruları iletir).`
      );
    } else {
      try {
        result = await ask(args);
      } catch (err) {
        result = deny(`Soru kokpite iletilemedi: ${err.message}`);
      }
    }
    return send({ jsonrpc: "2.0", id: m.id, result });
  }
  if (m.id !== undefined && m.id !== null) {
    send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "method not found" } });
  }
}

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    let m;
    try {
      m = JSON.parse(line);
    } catch {
      continue;
    }
    handle(m);
  }
});

// Claude closes stdin when the run ends; do not linger on an open poll.
process.stdin.on("end", () => process.exit(0));

module.exports = { handle };
