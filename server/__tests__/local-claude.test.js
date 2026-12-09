/**
 * @file local-claude.test.js
 * @description D2b: local Ollama model resolution, the local run environment, and chooser items.
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const lc = require("../lib/local-claude");

const discover =
  (models, running = true) =>
  async () => ({ running, models });
const m = (name, cloud = false) => ({ name, cloud });

describe("local-claude", () => {
  it("a model without the ollama: prefix is a normal run", async () => {
    assert.equal(await lc.resolveLocalModel("opus", discover([])), null);
    assert.equal(await lc.resolveLocalModel(null, discover([])), null);
  });

  it("resolves a pulled local model to its bare name", async () => {
    const r = await lc.resolveLocalModel(
      "ollama:qwen3-coder-next:latest",
      discover([m("qwen3-coder-next:latest")])
    );
    assert.equal(r.name, "qwen3-coder-next:latest");
    assert.match(r.baseUrl, /^http:\/\//);
  });

  it("refuses a missing model, a cloud tag, and a stopped Ollama", async () => {
    const code = (e) => e.code === "ELOCALMODEL" && e.status === 400;
    await assert.rejects(lc.resolveLocalModel("ollama:x:1b", discover([m("y:1b")])), code);
    await assert.rejects(
      lc.resolveLocalModel("ollama:glm-5.3:cloud", discover([m("glm-5.3:cloud", true)])),
      code
    );
    await assert.rejects(lc.resolveLocalModel("ollama:x:1b", discover([], false)), code);
  });

  it("local env points the CLI at Ollama with no API key and an isolated config dir", () => {
    const env = lc.localEnv(
      { ANTHROPIC_API_KEY: "secret", PATH: "/bin" },
      "http://127.0.0.1:11434"
    );
    assert.equal(env.ANTHROPIC_API_KEY, undefined);
    assert.equal(env.ANTHROPIC_BASE_URL, "http://127.0.0.1:11434");
    assert.equal(env.ANTHROPIC_AUTH_TOKEN, "ollama");
    assert.equal(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, "1");
    assert.match(env.CLAUDE_CONFIG_DIR, /local-claude$/);
    assert.equal(env.PATH, "/bin");
  });

  it("chooser items list local models only, with the ollama: prefix", async () => {
    const items = await lc.localModelItems(
      discover([
        m("qwen3.8:27b"),
        m("glm-5.3:cloud", true),
        { name: "nomic-embed-text:latest", embedding: true },
      ])
    );
    assert.deepEqual(
      items.map((i) => i.id),
      ["ollama:qwen3.8:27b"]
    );
    assert.equal(items[0].local, true);
    assert.deepEqual(await lc.localModelItems(discover([], false)), []);
  });
});
