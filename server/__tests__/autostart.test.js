/**
 * @file Verifies the launchd plist the autostart script writes: it runs `ai-cockpit start` without a browser tab, escapes paths, carries PATH over, and embeds no token.
 * @author Caglar Ulkuderner
 */
const { it } = require("node:test");
const assert = require("node:assert/strict");
const { buildPlist, LABEL } = require("../../scripts/autostart");

it("plist runs the launcher's start from the repo with PATH and no browser tab", () => {
  const xml = buildPlist({
    root: "/Users/a/R&D <x>",
    pathEnv: "/opt/homebrew/bin:/usr/bin",
    logFile: "/Users/a/.ai-cockpit/autostart.log",
  });
  assert.match(xml, new RegExp(`<string>${LABEL}</string>`));
  assert.match(
    xml,
    /<string>\/bin\/bash<\/string><string>\/Users\/a\/R&amp;D &lt;x&gt;\/bin\/ai-cockpit<\/string><string>start<\/string>/
  );
  assert.match(xml, /<key>PATH<\/key><string>\/opt\/homebrew\/bin:\/usr\/bin<\/string>/);
  assert.match(xml, /<key>AI_COCKPIT_NO_OPEN<\/key><string>1<\/string>/);
  // The launcher backgrounds the server and exits: launchd must not kill what it left running.
  assert.match(xml, /<key>AbandonProcessGroup<\/key><true\/>/);
  assert.doesNotMatch(xml, /TOKEN/);
});
