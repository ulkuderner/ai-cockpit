/**
 * @file The cockpit's own launchd agent for the Headroom proxy: KeepAlive so it restarts even while the cockpit is down; first install needs consent.
 * @author Caglar Ulkuderner
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const config = require("./config");
const status = require("./status");

const FLAGS = [
  "--no-http2",
  "--no-rate-limit",
  "--learn",
  "--no-memory-tools",
  "--no-memory-context",
];
const defaultDir = () => path.join(os.homedir(), "Library", "LaunchAgents");
const plistPath = (dir = defaultDir()) => path.join(dir, `${status.LABEL}.plist`);
const domain = () => `gui/${process.getuid()}`;

const fail = (code, body, msg) =>
  Object.assign(new Error(msg || body.reason), { status: code, body });

function xmlEscape(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** launchd plist for `headroom.cli proxy` on 127.0.0.1:6767. */
function plist(cfg) {
  const log = path.join(config.home(), "headroom.log");
  const args = [
    config.pythonPath(cfg),
    "-P",
    "-m",
    "headroom.cli",
    "proxy",
    "--host",
    "127.0.0.1",
    "--port",
    String(status.PORT),
    ...FLAGS,
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${status.LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args.map((a) => `    <string>${xmlEscape(a)}</string>`).join("\n")}
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>30</integer>
  <key>StandardOutPath</key>
  <string>${xmlEscape(log)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(log)}</string>
</dict>
</plist>
`;
}

const defaultExec = (cmd, args) => status.run(cmd, args, 10000);

async function start({
  confirm = false,
  exec = defaultExec,
  status: probe = status.get,
  dir,
} = {}) {
  const s = await probe();
  if (s.port6767 === "cockpit") return s;
  if (!s.engine.present) throw fail(412, { reason: "engine-missing", path: s.engine.path });
  if (s.port6767 !== "free") throw fail(409, { reason: "port-busy", owner: s.port6767 });
  const file = plistPath(dir);
  if (!fs.existsSync(file) && !confirm)
    throw fail(428, { needsConfirm: true, writes: [file] }, "onay gerekli");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.mkdirSync(config.home(), { recursive: true });
  fs.writeFileSync(file, plist(config.read()));
  await exec("launchctl", ["bootstrap", domain(), file]);
  return probe();
}

async function stop({ exec = defaultExec } = {}) {
  await exec("launchctl", ["bootout", `${domain()}/${status.LABEL}`]);
}

/** Stop and delete the agent file. */
async function uninstall({ exec = defaultExec, dir } = {}) {
  await stop({ exec });
  fs.rmSync(plistPath(dir), { force: true });
}

const installed = (dir) => fs.existsSync(plistPath(dir));

/** On cockpit start: bring up an already-consented agent if the port is free. Returns whether it started. */
async function autoStart({ exec = defaultExec, status: probe = status.get, dir } = {}) {
  if (!config.read().autoStart || !installed(dir)) return false;
  const s = await probe();
  if (s.port6767 !== "free" || !s.engine.present) return false;
  await start({ exec, status: probe, dir });
  return true;
}

module.exports = { FLAGS, plist, plistPath, start, stop, uninstall, installed, autoStart };
