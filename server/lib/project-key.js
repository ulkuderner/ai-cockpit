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
    // Not on this disk: another machine's path (agent token, SSH source) is kept verbatim under
    // that machine's name; without a machine the cwd simply no longer exists.
    return machine ? `yerel:${machine}:${cwd.replace(/\/+$/, "") || "/"}` : null;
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
