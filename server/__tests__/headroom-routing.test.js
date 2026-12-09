/**
 * @file Tests that cockpit-spawned Claude and Codex runs go through the Headroom proxy only when it is healthy and trusted, and local/opencode runs never do.
 * @author Caglar Ulkuderner
 */

const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.AI_COCKPIT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hr-routing-"));
process.env.CLAUDE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hr-routing-claude-"));
const route = require("../lib/headroom/route-env");
const spawner = require("../lib/run-spawner");
const agents = require("../lib/flows/agents");

const PROXY = "http://127.0.0.1:6767";
beforeEach(() => {
  route._setState({ ok: true, owner: "cockpit" });
  delete process.env.ANTHROPIC_BASE_URL;
});

test("routing() is sync and routes claude and codex from the cached state", () => {
  assert.deepEqual(route.routing("claude"), {
    routed: true,
    env: { ANTHROPIC_BASE_URL: PROXY },
    args: [],
  });
  assert.deepEqual(route.routing("codex"), {
    routed: true,
    env: {},
    args: ["-c", `openai_base_url="${PROXY}/v1"`],
  });
});

test("routing() is direct when unhealthy, untrusted or for other agents", () => {
  route._setState({ ok: false, owner: "cockpit" });
  assert.equal(route.routing("claude").routed, false);
  route._setState({ ok: true, owner: "other" });
  assert.deepEqual(route.routing("claude"), { routed: false, env: {}, args: [] });
  route._setState({ ok: true, owner: "cockpit" });
  assert.equal(route.routing("opencode").routed, false);
});

test("routing() fails closed when the cached probe is stale", () => {
  route._setState({ ok: true, owner: "cockpit", at: Date.now() - 60_000 });
  assert.deepEqual(route.routing("claude"), { routed: false, env: {}, args: [] });
});

test("routing() tags a project path only on the cockpit's own proxy", () => {
  assert.deepEqual(route.routing("claude", { project: "akis-7" }).env, {
    ANTHROPIC_BASE_URL: `${PROXY}/p/akis-7`,
  });
  assert.deepEqual(route.routing("codex", { project: "akis-7" }).args, [
    "-c",
    `openai_base_url="${PROXY}/p/akis-7/v1"`,
  ]);
  route._setState({ ok: true, owner: "headroom-app" });
  assert.deepEqual(route.routing("claude", { project: "akis-7" }).env, {
    ANTHROPIC_BASE_URL: PROXY,
  });
});

test("claude run env points at the proxy when healthy", () => {
  const { env, headroom } = spawner.spawnEnv(null);
  assert.equal(env.ANTHROPIC_BASE_URL, PROXY);
  assert.equal(headroom, "routed");
});

test("claude run env is untouched when the proxy is down", () => {
  route._setState({ ok: false, owner: "free" });
  process.env.ANTHROPIC_BASE_URL = "https://example.invalid";
  const { env, headroom } = spawner.spawnEnv(null);
  assert.equal(env.ANTHROPIC_BASE_URL, "https://example.invalid");
  assert.equal(headroom, "direct");
});

test("claude run env carries the flow run's project tag", () => {
  assert.equal(spawner.spawnEnv(null, "akis-7").env.ANTHROPIC_BASE_URL, `${PROXY}/p/akis-7`);
});

test("local-model runs keep their own base url", () => {
  const { env, headroom } = spawner.spawnEnv({ baseUrl: "http://127.0.0.1:11434" });
  assert.equal(env.ANTHROPIC_BASE_URL, "http://127.0.0.1:11434");
  assert.equal(headroom, "local");
});

test("flow codex step gets the -c override before exec; opencode gets nothing", () => {
  const args = agents.codexArgs({ cwd: "/w", dirs: [], model: "m", prompt: "p" });
  assert.deepEqual(args.slice(0, 3), ["-c", `openai_base_url="${PROXY}/v1"`, "exec"]);
  route._setState({ ok: false, owner: "free" });
  assert.equal(agents.codexArgs({ cwd: "/w", dirs: [], model: null, prompt: "p" })[0], "exec");
});

test("when settings.json already routes to 6767, the run tag goes in --settings so it wins", () => {
  const settings = path.join(process.env.CLAUDE_HOME, "settings.json");
  fs.writeFileSync(settings, JSON.stringify({ env: { ANTHROPIC_BASE_URL: PROXY } }));
  try {
    const { args } = spawner.spawnEnv(null, "akis-9");
    assert.deepEqual(args, [
      "--settings",
      JSON.stringify({ env: { ANTHROPIC_BASE_URL: `${PROXY}/p/akis-9` } }),
    ]);
  } finally {
    fs.rmSync(settings);
  }
  assert.deepEqual(spawner.spawnEnv(null, "akis-9").args, []);
});
