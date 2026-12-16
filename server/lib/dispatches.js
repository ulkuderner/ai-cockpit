/**
 * @file AI Cockpit "outgoing prompts": what an orchestrating agent sent to other agents. Reads PreToolUse hook events and extracts (a) Claude Code subagent calls (Agent/Task tool: type, description, prompt, model) and (b) other agent CLIs launched through Bash (cursor-agent, codex, gemini, claude -p) with the prompt recovered from the command line or heredoc.
 * @author Caglar Ulkuderner
 */

const { db } = require("../db");

// The CLI must sit in command position (line start, after ; && || | ( $( or env assignments),
// checked on the command with quoted text and heredoc bodies removed so mentions don't count.
const CLI_RE =
  /(?:^|[;&|(\n]|\$\()\s*(?:(?:sudo|env|exec|nohup|time)\s+)*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(?:\S*\/)?(cursor-agent|codex|gemini|claude)(?=\s|$)/m;

// Commands longer than this are not parsed (keeps the regexes cheap on hostile input).
const MAX_CMD = 50_000;

/** Linear heredoc scan: { body, start, end } of the first `<<WORD` … `WORD` block, or null. */
function heredoc(cmd) {
  const open = /<<-?\s*['"]?(\w+)['"]?[^\n]*\n/.exec(cmd);
  if (!open) return null;
  const word = open[1];
  const bodyStart = open.index + open[0].length;
  const lines = cmd.slice(bodyStart).split("\n");
  let offset = bodyStart;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() === word) {
      return {
        body: cmd.slice(bodyStart, offset).replace(/\n$/, ""),
        start: open.index,
        end: offset + lines[i].length,
      };
    }
    offset += lines[i].length + 1;
  }
  return null;
}

function shellSkeleton(cmd) {
  let out = cmd;
  for (let h = heredoc(out), guard = 0; h && guard < 20; h = heredoc(out), guard++) {
    out = out.slice(0, h.start) + "<<HEREDOC" + out.slice(h.end);
  }
  return out.replace(/'(?:[^']|'\\'')*'|"(?:[^"\\]|\\.)*"/g, "''");
}

/**
 * Project folders the user configured in the cockpit (plan repos, community clone). Only these are
 * trusted for reading prompt files: event content may come from another machine, so a `cd` in the
 * command must never decide what is readable.
 */
function trustedRoots() {
  const fs = require("fs");
  const path = require("path");
  const roots = [];
  const add = (dir) => {
    try {
      const real = fs.realpathSync(dir);
      if (!real.split(path.sep).some((p) => p.startsWith("."))) roots.push(real);
    } catch {
      /* gone */
    }
  };
  try {
    const plan = require("./plan");
    for (const p of plan.readState().plans) {
      let dir = path.dirname(p.file);
      while (dir !== path.dirname(dir) && !fs.existsSync(path.join(dir, ".git")))
        dir = path.dirname(dir);
      add(fs.existsSync(path.join(dir, ".git")) ? dir : path.dirname(p.file));
    }
  } catch {
    /* no plans */
  }
  try {
    const c = require("./community").readConfig();
    if (c?.localPath) add(c.localPath);
  } catch {
    /* no community config */
  }
  return roots;
}

/**
 * Prompt kept in a file (`"$(cat brief.md)"`, `< brief.md`). Read only when the resolved file is a
 * regular, non-hidden file inside a trusted project folder, and only its first 20 KB; otherwise
 * just its name. `workdir` only resolves relative paths.
 */
function fromFile(file, workdir, roots = trustedRoots()) {
  const fs = require("fs");
  const path = require("path");
  const label = `(${file} dosyasından)`;
  try {
    const real = fs.realpathSync(path.resolve(workdir || "/", file));
    const root = roots.find((r) => real.startsWith(r + path.sep));
    if (!root) return label;
    if (
      path
        .relative(root, real)
        .split(path.sep)
        .some((p) => p.startsWith("."))
    )
      return label;
    if (!fs.statSync(real).isFile()) return label;
    const fd = fs.openSync(real, "r");
    try {
      const buf = Buffer.alloc(20_000);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      return buf.subarray(0, n).toString("utf8").trim() || label;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return label;
  }
}

/** Heredoc body wins, else a prompt file, else the longest quoted string. */
function extractPrompt(cmd, workdir = null, roots) {
  const here = heredoc(cmd);
  if (here) return here.body.trim();
  const file = /\$\(\s*cat\s+['"]?([^)'"\s]+)['"]?\s*\)|\s<\s*['"]?([^\s|;&'"]+)/.exec(cmd);
  if (file) return fromFile(file[1] || file[2], workdir, roots);
  const quoted = [];
  const re = /'((?:[^']|'\\'')*)'|"((?:[^"\\]|\\.)*)"/g;
  let m;
  while ((m = re.exec(cmd))) {
    const v = m[1] != null ? m[1].replace(/'\\''/g, "'") : m[2].replace(/\\(.)/g, "$1");
    quoted.push(v);
  }
  const best = quoted.sort((a, b) => b.length - a.length)[0];
  return best && best.length >= 12 ? best.trim() : null;
}

function flag(cmd, names) {
  for (const n of names) {
    const m = new RegExp(`${n}[=\\s]+['"]?([^'"\\s]+)`).exec(cmd);
    if (m) return m[1];
  }
  return null;
}

/** Pure: one PreToolUse event → a dispatch record, or null when it is not an agent call. */
function toDispatch(ev) {
  let data;
  try {
    data = JSON.parse(ev.data || "{}");
  } catch {
    return null;
  }
  const input = data.tool_input || {};
  const base = { id: ev.id, session_id: ev.session_id, at: ev.created_at };
  if (ev.tool_name === "Agent" || ev.tool_name === "Task") {
    if (!input.prompt) return null;
    return {
      ...base,
      kind: "subagent",
      target: input.subagent_type || "general-purpose",
      description: input.description || null,
      model: input.model || null,
      background: !!input.run_in_background,
      prompt: String(input.prompt),
    };
  }
  if (
    ev.tool_name === "Bash" &&
    typeof input.command === "string" &&
    input.command.length <= MAX_CMD
  ) {
    const m = CLI_RE.exec(shellSkeleton(input.command));
    if (!m) return null;
    const target = m[1];
    // `claude` only counts in non-interactive print mode; `codex` only for exec/one-shot runs.
    if (target === "claude" && !/\s(-p|--print)\b/.test(input.command)) return null;
    if (target === "codex" && !/codex\s+(exec|e)\b|codex\s+-q\b/.test(input.command)) return null;
    // Where the CLI actually works: --workspace, else the last `cd` before it, else the session's cwd.
    const at = input.command.lastIndexOf(target);
    const before = input.command.slice(0, at);
    const cds = [...before.matchAll(/(?:^|[;&|\n(])\s*cd\s+(['"]?)([^'";&|\n]+)\1/g)];
    const workdir =
      flag(input.command, ["--workspace"]) || (cds.length ? cds[cds.length - 1][2].trim() : null);
    // The prompt is an argument of the CLI: only look at the text after its (last) invocation.
    const prompt = extractPrompt(input.command.slice(at), workdir || ev.cwd || null);
    if (!prompt) return null;
    return {
      ...base,
      kind: "cli",
      target,
      description: input.description || null,
      model: flag(input.command, ["--model", "-m"]),
      background: !!input.run_in_background,
      prompt,
      workdir,
    };
  }
  return null;
}

/** scope: an SQL predicate on s.project_key (scope.scopeSql); default unrestricted. */
function list({ session, limit = 100, scope = { sql: "1=1", params: [] } } = {}) {
  const lim = Math.min(Math.max(Number(limit) || 100, 1), 500);
  const rows = db
    .prepare(
      `SELECT e.id, e.session_id, e.tool_name, e.data, e.created_at, s.name AS session_name, s.cwd
       FROM events e JOIN sessions s ON s.id = e.session_id
       WHERE e.event_type = 'PreToolUse'
         AND (e.tool_name IN ('Agent','Task')
              OR (e.tool_name = 'Bash' AND (e.data LIKE '%cursor-agent%' OR e.data LIKE '%codex %'
                  OR e.data LIKE '%gemini %' OR e.data LIKE '%claude %')))
         ${session ? "AND e.session_id = ?" : ""}
         AND ${scope.sql}
       ORDER BY e.id DESC LIMIT ?`
    )
    .all(...(session ? [session] : []), ...scope.params, lim * 3);
  const out = [];
  for (const r of rows) {
    const d = toDispatch(r);
    if (d) out.push({ ...d, session_name: r.session_name, cwd: d.workdir || r.cwd });
    if (out.length >= lim) break;
  }
  return { items: out };
}

module.exports = { list, toDispatch, extractPrompt };
