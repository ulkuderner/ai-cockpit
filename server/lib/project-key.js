/**
 * @file Stable project key: normalized git remote, or a machine-local fallback.
 * @author Caglar Ulkuderner
 */

const os = require("os");
const { execFileSync } = require("child_process");
const { repoKey } = require("./repo-label");
const { gitSafeEnv } = require("./git-env");

/** "host/path" without credentials, port, trailing slash or .git; null when not a remote. */
function normalizeRemote(url) {
  if (typeof url !== "string") return null;
  const s = url.trim();
  let host, p;
  // user@ is optional: stored remotes have it stripped (git@github.com:a/b -> github.com:a/b)
  const scp = s.match(/^(?:[^@\s/:]+@)?([^:/\s]*\.[^:/\s]*|(?<=@)[^:/\s]+):(?!\/\/)(.+)$/);
  if (scp) [, host, p] = scp;
  else {
    try {
      const u = new URL(s);
      host = u.hostname;
      p = u.pathname;
    } catch {
      return null;
    }
  }
  p = p
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/, "");
  return host && p ? `${host.toLowerCase()}/${p}` : null;
}

function projectKey({ remoteUrl, cwd, machine } = {}) {
  const remote = normalizeRemote(remoteUrl);
  if (remote) return remote;
  if (!cwd) return null;
  try {
    return `yerel:${machine || os.hostname()}:${repoKey(cwd)}`;
  } catch {
    return null; // cwd no longer exists
  }
}

/** The git origin remote of a directory, or null. */
function originUrl(cwd) {
  if (typeof cwd !== "string" || !cwd) return null;
  try {
    return (
      execFileSync("git", ["config", "--get", "remote.origin.url"], {
        cwd,
        env: gitSafeEnv(),
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 5000,
      }).trim() || null
    );
  } catch {
    return null; // not a git repo, no origin, or a missing directory
  }
}

module.exports = { projectKey, normalizeRemote, originUrl };
