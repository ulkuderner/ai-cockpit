/**
 * @file Headroom learn for the cockpit: dry-run after a flow run (once per run), parse the would-write bullets into suggestions, and apply only with explicit consent.
 * @author Caglar Ulkuderner
 */

const fs = require("fs");
const path = require("path");
const { execFile, execFileSync } = require("child_process");
const config = require("./config");

const MAX_RUNS = 500;
const file = () => path.join(config.home(), "headroom-learn.json");

function load() {
  try {
    const d = JSON.parse(fs.readFileSync(file(), "utf8"));
    return { runs: Array.isArray(d.runs) ? d.runs : [], results: d.results || {} };
  } catch {
    return { runs: [], results: {} };
  }
}
function save(d) {
  fs.mkdirSync(config.home(), { recursive: true });
  const tmp = `${file()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(d), { mode: 0o600 });
  fs.renameSync(tmp, file());
}

/** Runs the engine CLI; resolves { code, stdout } (stderr folded in, the CLI prints errors on stdout). */
function exec(args) {
  const python = config.pythonPath(config.read());
  if (!fs.existsSync(python)) return Promise.resolve({ code: 127, stdout: "" });
  return new Promise((resolve) =>
    execFile(
      python,
      ["-P", "-m", "headroom.cli", ...args],
      { timeout: 10 * 60_000, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) =>
        resolve({ code: err ? (err.code ?? 1) : 0, stdout: `${stdout || ""}${stderr || ""}` })
    )
  );
}

/** A worktree's main repository (parent of the git common dir); the path itself when git fails. */
function mainRepo(p) {
  try {
    const common = execFileSync(
      "git",
      ["-C", p, "rev-parse", "--path-format=absolute", "--git-common-dir"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }
    ).trim();
    return path.dirname(common);
  } catch {
    return p;
  }
}

/** Pure: bullet lines inside "[WOULD WRITE]" blocks. */
function parse(stdout) {
  const out = [];
  let inside = false;
  for (const raw of String(stdout).split("\n")) {
    const line = raw.trim();
    if (line.startsWith("[WOULD WRITE]")) inside = true;
    else if (line.startsWith("Dry run")) inside = false;
    else if (inside && line.startsWith("- ")) out.push(line.slice(2).trim());
  }
  return out;
}

const args = (project, model, apply) => [
  "learn",
  ...(apply ? ["--apply"] : []),
  "--project",
  project,
  ...(model ? ["--model", model] : []),
];

async function dryRun({ project, model = config.read().learnModel, execImpl = exec }) {
  const r = await execImpl(args(project, model, false));
  if (r.code !== 0) {
    return /^Error:/m.test(r.stdout)
      ? { project, skipped: "model-yok" }
      : { project, skipped: "hata" };
  }
  return { project, recommendations: parse(r.stdout) };
}

const FENCE_START = "<!-- >>> ai-cockpit:headroom-learn >>> -->";
const FENCE_END = "<!-- <<< ai-cockpit:headroom-learn <<< -->";

/**
 * Writes exactly the recommendations the user saw (the stored dry run) into a fenced section of the project's
 * CLAUDE.local.md; never re-runs the model, so the approved text is the written text.
 */
async function apply({ project, confirm, signature }) {
  const file = path.join(project, "CLAUDE.local.md");
  if (confirm !== true) {
    const e = new Error("onay gerekli");
    e.status = 428;
    e.body = { needsConfirm: true, writes: [file] };
    throw e;
  }
  const d = load();
  const recs = d.results[project]?.recommendations;
  if (!Array.isArray(recs) || recs.length === 0) {
    const e = new Error("uygulanacak öneri yok");
    e.status = 404;
    throw e;
  }
  // Consent is bound to the card the user saw: a newer dry run changes `at` and needs a fresh look.
  if (signature !== d.results[project].at) {
    const e = new Error("öneri değişti, kartı yenileyin");
    e.status = 409;
    throw e;
  }
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (st && !st.isFile()) {
    const e = new Error("CLAUDE.local.md düz dosya değil");
    e.status = 409;
    throw e;
  }
  const block = [
    FENCE_START,
    "## Headroom öğrenimleri",
    ...recs.map((r) => `- ${r}`),
    FENCE_END,
  ].join("\n");
  const old = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const i = old.indexOf(FENCE_START);
  const j = old.indexOf(FENCE_END, i);
  const next =
    i >= 0 && j > i
      ? old.slice(0, i) + block + old.slice(j + FENCE_END.length)
      : `${old}${old && !old.endsWith("\n") ? "\n" : ""}${old ? "\n" : ""}${block}\n`;
  if (old) {
    const dir = path.join(config.home(), "backups");
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    fs.writeFileSync(path.join(dir, `CLAUDE.local.md.${stamp}.bak`), old, { mode: 0o600 });
  }
  // Random name + O_EXCL: the temp file can never follow a planted path.
  const tmp = path.join(
    project,
    `.ai-cockpit-${require("crypto").randomBytes(6).toString("hex")}.tmp`
  );
  fs.writeFileSync(tmp, next, { flag: "wx" });
  fs.renameSync(tmp, file);
  delete d.results[project];
  save(d);
  return { applied: true, file };
}

/** Store a dry run's recommendations for the suggestions rule. */
function remember(result) {
  if (!result.recommendations) return;
  const d = load();
  d.results[result.project] = { ...result, at: new Date().toISOString() };
  save(d);
}

/** After a finished flow run: at most one dry run per run id. */
async function afterFlow({ runId, repo, execImpl = exec, mainRepo: resolve = mainRepo }) {
  const d = load();
  if (d.runs.includes(runId)) return null;
  d.runs = [...d.runs, runId].slice(-MAX_RUNS);
  save(d);
  const result = await dryRun({ project: resolve(repo), execImpl });
  remember(result);
  return result;
}

const results = () => Object.values(load().results);

module.exports = { dryRun, apply, afterFlow, remember, results, parse, mainRepo };
