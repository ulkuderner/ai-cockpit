/**
 * @file Runs read-only Headroom engine CLI reports (audit-reads, output-savings) with a timeout and a 10-minute cache.
 * @author Caglar Ulkuderner
 */

const fs = require("fs");
const { execFile } = require("child_process");
const config = require("./config");

const TTL_MS = 10 * 60_000;
const cache = new Map();

/** { available:false } without an engine; else { available:true, stdout } or { available:true, error }. */
function cli(args, { timeoutMs = 60_000 } = {}) {
  const python = config.pythonPath(config.read());
  if (!fs.existsSync(python)) return Promise.resolve({ available: false });
  const key = args.join("\u0000");
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return Promise.resolve(hit.value);
  return new Promise((resolve) => {
    execFile(
      python,
      ["-P", "-m", "headroom.cli", ...args],
      { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout) => {
        const value = err
          ? {
              available: true,
              error: err.killed ? "zaman aşımı" : String(err.message).slice(0, 300),
            }
          : { available: true, stdout: String(stdout) };
        if (!err) cache.set(key, { at: Date.now(), value });
        resolve(value);
      }
    );
  });
}

module.exports = { cli };
