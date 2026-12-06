/**
 * @file Tests for Ollama and LM Studio discovery against fake local servers.
 * @author Caglar Ulkuderner
 */

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const { discoverOllama, discoverLmStudio } = require("../lib/local-models");

const servers = [];
async function serve(handler) {
  const s = http.createServer(handler);
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  servers.push(s);
  return `http://127.0.0.1:${s.address().port}`;
}
const json = (res, obj) => {
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(obj));
};

let fakeUrl, badJsonUrl, slowUrl, lmUrl;
before(async () => {
  fakeUrl = await serve((req, res) => {
    if (req.url === "/api/tags")
      return json(res, {
        models: [
          {
            name: "qwen3.6:latest",
            size: 100,
            details: { parameter_size: "8B", quantization_level: "Q4" },
          },
          { name: "glm-x:cloud", size: 1 },
          { name: "other:7b", size: 2 },
        ],
      });
    if (req.url === "/api/ps")
      return json(res, {
        models: [
          { name: "qwen3.6:latest", size_vram: 5137025024, expires_at: "t", context_length: 4096 },
        ],
      });
    res.statusCode = 404;
    res.end();
  });
  badJsonUrl = await serve((_req, res) => res.end("{nope"));
  slowUrl = await serve(() => {});
  lmUrl = await serve((req, res) => {
    if (req.url === "/v1/models") return json(res, { data: [{ id: "model-id", object: "model" }] });
    res.statusCode = 404;
    res.end();
  });
});
after(() => servers.forEach((s) => (s.closeAllConnections(), s.close())));

test("ollama: tags merged with ps, loaded flag and vram", async () => {
  const r = await discoverOllama(fakeUrl);
  assert.equal(r.running, true);
  const q = r.models.find((m) => m.name === "qwen3.6:latest");
  assert.equal(q.loaded, true);
  assert.equal(q.size_vram, 5137025024);
  assert.equal(q.parameter_size, "8B");
  assert.equal(r.models.find((m) => m.name === "other:7b").loaded, false);
});

test("ollama: cloud flag from :cloud and -cloud suffix", async () => {
  const r = await discoverOllama(fakeUrl);
  assert.equal(r.models.find((m) => m.name === "glm-x:cloud").cloud, true);
  assert.equal(r.models.find((m) => m.name === "qwen3.6:latest").cloud, false);
});

test("closed port, bad json and slow server never throw", async () => {
  assert.deepEqual(await discoverOllama("http://127.0.0.1:1"), { running: false, models: [] });
  assert.equal((await discoverOllama(badJsonUrl)).running, false);
  const t0 = Date.now();
  await discoverOllama(slowUrl, 300);
  assert.ok(Date.now() - t0 < 1500);
});

test("non-loopback base url is refused", async () => {
  assert.equal((await discoverOllama("http://10.0.0.5:11434")).running, false);
});

test("lm studio: v1/models ids", async () => {
  const r = await discoverLmStudio(lmUrl);
  assert.deepEqual(
    r.models.map((m) => m.id),
    ["model-id"]
  );
  assert.equal(r.models[0].loaded, null);
});

test("a redirect from the local service is not followed", async () => {
  let hit = 0;
  const target = await serve((req, res) => {
    hit++;
    json(res, { models: [{ name: "x" }] });
  });
  const redirecting = await serve((req, res) => {
    res.writeHead(302, { location: `${target}${req.url}` });
    res.end();
  });
  assert.deepEqual(await discoverOllama(redirecting), { running: false, models: [] });
  assert.equal(hit, 0);
});
