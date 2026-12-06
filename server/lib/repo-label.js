/**
 * @file Per-repo data label (cloud-ok or local-only) kept in the cockpit's own models.json and enforced when an agent is chosen.
 * @author Caglar Ulkuderner
 */

const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const { gitSafeEnv } = require("./git-env");
const { readStore, writeStore } = require("./model-registry");

const LABELS = new Set(["cloud-ok", "local-only"]);
const CLOUD_AGENTS = new Set(["claude", "codex", "cursor", "gemini"]);

/** Main repo root shared by all worktrees; the real path of cwd when it is not a git repo. */
function repoKey(cwd) {
  const real = fs.realpathSync(cwd);
  try {
    const common = execFileSync(
      "git",
      ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      {
        cwd: real,
        env: gitSafeEnv(),
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 5000,
      }
    ).trim();
    if (common) return fs.realpathSync(path.dirname(common));
  } catch {}
  return real;
}

function readHint(cwd) {
  try {
    const v = JSON.parse(
      fs.readFileSync(path.join(cwd, ".ai-cockpit", "repo.json"), "utf8")
    )?.label;
    return LABELS.has(v) ? v : null;
  } catch {
    return null;
  }
}

/** The repo file is only a hint; the decision comes from the cockpit store. */
function getLabel(cwd) {
  const stored = readStore().labels?.[repoKey(cwd)];
  const hint = readHint(cwd);
  return LABELS.has(stored)
    ? { label: stored, explicit: true, hint }
    : { label: "local-only", explicit: false, hint };
}

function setLabel(cwd, label) {
  if (!LABELS.has(label)) throw Object.assign(new Error("Geçersiz etiket"), { status: 400 });
  const store = readStore();
  writeStore({ ...store, labels: { ...(store.labels || {}), [repoKey(cwd)]: label } });
  return { label, explicit: true };
}

const enforceUnlabeled = () => readStore().settings?.enforceUnlabeled === true;

function setEnforceUnlabeled(value) {
  if (typeof value !== "boolean")
    throw Object.assign(new Error("enforceUnlabeled true veya false olmalı"), { status: 400 });
  const store = readStore();
  writeStore({ ...store, settings: { ...(store.settings || {}), enforceUnlabeled: value } });
  return { enforceUnlabeled: value };
}

const agentAllowed = (label, provider) => !(label === "local-only" && CLOUD_AGENTS.has(provider));
const routeAllowed = (label, route) => !(label === "local-only" && route?.kind === "cloud");

function enforceLabel(cwd, provider) {
  const { label, explicit } = getLabel(cwd);
  if (!explicit && !enforceUnlabeled()) return;
  if (!agentAllowed(label, provider))
    throw Object.assign(new Error("Bu repo yalnız yerel model etiketli"), {
      status: 403,
      code: "ELABEL",
    });
}

module.exports = {
  CLOUD_AGENTS,
  repoKey,
  getLabel,
  setLabel,
  enforceUnlabeled,
  setEnforceUnlabeled,
  agentAllowed,
  routeAllowed,
  enforceLabel,
};
