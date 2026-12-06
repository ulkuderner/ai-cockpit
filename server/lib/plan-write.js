/**
 * @file Safe writes for task completion: ticks a task's checkboxes in the plan file and appends a "complete" line to the SDD ledger, never following symlinks out of the repo and never overwriting a file that changed since it was read.
 * @author Caglar Ulkuderner
 */

const fs = require("fs");
const path = require("path");
const { parsePlanSections, readLedger } = require("./plan");

const err = (code, message) => Object.assign(new Error(message), { code });
const inside = (root, p) => p === root || p.startsWith(root + path.sep);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Plan file path (lexical, not resolved) after checks: not a symlink itself and its real path stays inside the real root. */
function safePlan(root, planFile) {
  const rootReal = fs.realpathSync(root);
  const abs = path.resolve(root, planFile);
  if (fs.lstatSync(abs).isSymbolicLink()) throw err("UNSAFE_PATH", "Plan dosyası sembolik bağ");
  if (!inside(rootReal, fs.realpathSync(abs)))
    throw err("UNSAFE_PATH", "Plan dosyası depo dışında");
  return abs;
}

/** Text with this task's `- [ ]` boxes ticked; only those characters change, line endings stay. */
function tick(text, id) {
  const sec = parsePlanSections(text).find((s) => s.id === String(id).toLowerCase());
  if (!sec) throw err("NO_SECTION", `Planda Task ${id} bölümü yok`);
  const lines = text.split("\n"); // a CR stays at its line's end
  const from = sec.line + (sec.issue != null ? 2 : 1);
  const to = from + (sec.body === "" ? 0 : sec.body.split("\n").length);
  let ticked = 0;
  for (let i = from; i < to && i < lines.length; i++) {
    const next = lines[i].replace(/^(\s*- )\[ \]/, "$1[x]");
    if (next !== lines[i]) ticked++;
    lines[i] = next;
  }
  return { text: lines.join("\n"), ticked };
}

/** Number of open `- [ ]` boxes in the task's section; writes nothing. */
function openBoxes({ root, planFile, id }) {
  return tick(fs.readFileSync(safePlan(root, planFile), "utf8"), id).ticked;
}

/** Tick the task's open boxes. `beforeWrite` runs between the first read and the re-check (tests change the file there). */
function tickPlanTask({ root, planFile, id, beforeWrite }) {
  const file = safePlan(root, planFile);
  const before = fs.readFileSync(file, "utf8");
  const { text, ticked } = tick(before, id);
  if (!ticked) return { changed: false, ticked: 0 };
  if (beforeWrite) beforeWrite();
  const mode = fs.statSync(file).mode & 0o7777;
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`);
  try {
    fs.writeFileSync(tmp, text, { flag: "wx", mode });
    fs.chmodSync(tmp, mode);
    // The check sits right before the rename: a concurrent edit is refused, not overwritten.
    if (fs.readFileSync(file, "utf8") !== before)
      throw err("CHANGED", "Plan dosyası okunduktan sonra değişti");
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return { changed: true, ticked };
}

/** Make `dir` (under the real root), refusing when any existing part resolves outside it. */
function mkdirInside(rootReal, dir) {
  let up = dir;
  while (!fs.existsSync(up)) up = path.dirname(up);
  if (!inside(rootReal, fs.realpathSync(up)))
    throw err("UNSAFE_PATH", "Defter klasörü depo dışında");
  fs.mkdirSync(dir, { recursive: true });
  if (!inside(rootReal, fs.realpathSync(dir)))
    throw err("UNSAFE_PATH", "Defter klasörü depo dışında");
}

/** The run directory whose plan-path names this plan, or a new `<date>-<plan name>` one. */
function runDir(root, rootReal, planFile, now) {
  const base = path.join(root, ".superpowers", "sdd");
  let runs = [];
  try {
    runs = fs.readdirSync(base).sort();
  } catch {
    // no ledger yet
  }
  for (const run of runs) {
    try {
      const target = fs.readFileSync(path.join(base, run, "plan-path"), "utf8").trim();
      if (path.resolve(root, target) === path.resolve(root, planFile)) return path.join(base, run);
    } catch {
      // not a run directory
    }
  }
  const day = now.toISOString().slice(0, 10);
  const dir = path.join(base, `${day}-${path.basename(planFile, ".md")}`);
  mkdirInside(rootReal, dir);
  try {
    // "wx": a planted file or symlink at plan-path is never written through.
    fs.writeFileSync(
      path.join(dir, "plan-path"),
      path.relative(path.resolve(root), path.resolve(root, planFile)) + "\n",
      { flag: "wx" }
    );
  } catch {
    throw err("UNSAFE_PATH", "Defter klasörü güvenli değil");
  }
  return dir;
}

/** Append `Task <id>: complete` to this plan's SDD ledger unless it is already there. */
function appendLedger({ root, planFile, id, note, now = new Date() }) {
  const rootReal = fs.realpathSync(root);
  const key = String(id).toLowerCase();
  if (readLedger(root, planFile).done.has(key)) return { changed: false, file: null };
  const dir = runDir(root, rootReal, planFile, now);
  if (!inside(rootReal, fs.realpathSync(dir)))
    throw err("UNSAFE_PATH", "Defter klasörü depo dışında");
  const file = path.join(dir, "progress.md");
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = `${now.getDate()} ${MONTHS[now.getMonth()]} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
  let lead = "";
  try {
    const old = fs.readFileSync(file, "utf8");
    if (old && !old.endsWith("\n")) lead = "\n";
  } catch {
    // new file
  }
  let fd;
  try {
    if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("link");
    fd = fs.openSync(
      file,
      fs.constants.O_APPEND |
        (fs.constants.O_NOFOLLOW || 0) |
        fs.constants.O_CREAT |
        fs.constants.O_WRONLY,
      0o644
    );
  } catch {
    throw err("UNSAFE_PATH", "Defter dosyası güvenli değil");
  }
  try {
    fs.writeSync(fd, `${lead}- ${stamp}: Task ${key}: complete${note ? ` (${note})` : ""}\n`);
  } finally {
    fs.closeSync(fd);
  }
  return { changed: true, file };
}

module.exports = { tickPlanTask, appendLedger, openBoxes };
