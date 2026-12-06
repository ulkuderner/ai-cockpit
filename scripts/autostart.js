#!/usr/bin/env node
/**
 * @file autostart.js
 * @description Runs `ai-cockpit start` at macOS login with a per-user launchd agent.
 *   `ai-cockpit autostart on|off|status`. Secrets stay where the launcher keeps them; the plist holds none.
 * @author Caglar Ulkuderner
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const LABEL = "net.ai-cockpit.server";
const ROOT = path.resolve(__dirname, "..");

const xml = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]
  );

/** The plist text. PATH is copied so the launcher and the agents it spawns (node, claude, codex, opencode) are found. */
function buildPlist({ root, pathEnv, logFile }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>/bin/bash</string><string>${xml(path.join(root, "bin", "ai-cockpit"))}</string><string>start</string></array>
  <key>WorkingDirectory</key><string>${xml(root)}</string>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>${xml(pathEnv)}</string><key>AI_COCKPIT_NO_OPEN</key><string>1</string></dict>
  <key>RunAtLoad</key><true/>
  <key>AbandonProcessGroup</key><true/>
  <key>StandardOutPath</key><string>${xml(logFile)}</string>
  <key>StandardErrorPath</key><string>${xml(logFile)}</string>
</dict>
</plist>
`;
}

function main(cmd) {
  if (process.platform !== "darwin") throw new Error("autostart yalnız macOS'ta (launchd) çalışır");
  const plistPath = path.join(os.homedir(), "Library", "LaunchAgents", `${LABEL}.plist`);
  const domain = `gui/${process.getuid()}`;
  const launchctl = (...a) => execFileSync("launchctl", a, { stdio: "pipe", encoding: "utf8" });
  const loaded = () => {
    try {
      launchctl("print", `${domain}/${LABEL}`);
      return true;
    } catch {
      return false;
    }
  };
  if (cmd === "on") {
    const logFile = path.join(os.homedir(), ".ai-cockpit", "autostart.log");
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    fs.mkdirSync(path.dirname(plistPath), { recursive: true });
    const pathEnv = process.env.PATH || "/usr/bin:/bin";
    fs.writeFileSync(plistPath, buildPlist({ root: ROOT, pathEnv, logFile }));
    // bootout would stop nothing that matters: the job only runs the launcher, which exits.
    if (loaded()) launchctl("bootout", `${domain}/${LABEL}`);
    launchctl("bootstrap", domain, plistPath);
    console.log(`Açılışta başlatma açık; kokpit şimdi de başlatıldı. Günlük: ${logFile}`);
  } else if (cmd === "off") {
    if (loaded()) launchctl("bootout", `${domain}/${LABEL}`);
    fs.rmSync(plistPath, { force: true });
    console.log(
      "Açılışta başlatma kapalı. Çalışan kokpit açık kalır (durdurmak için: ai-cockpit stop)."
    );
  } else if (cmd === "status") {
    console.log(loaded() ? `açık (${plistPath})` : "kapalı");
  } else {
    console.log("Kullanım: ai-cockpit autostart on|off|status");
    process.exitCode = 1;
  }
}

if (require.main === module) main(process.argv[2]);

module.exports = { buildPlist, LABEL };
