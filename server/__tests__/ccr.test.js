/**
 * @file Tests for ccr install preview, status and config generation; ccr is never executed.
 * @author Caglar Ulkuderner
 */

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const ccr = require("../lib/ccr");

let root, ccrHome, prevCcr, prevPath;
before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "ccr-test-"));
  ccrHome = path.join(root, "ccr-home");
  fs.mkdirSync(ccrHome);
  prevCcr = process.env.CCR_HOME;
  prevPath = process.env.PATH;
  process.env.CCR_HOME = ccrHome;
});
after(() => {
  if (prevCcr === undefined) delete process.env.CCR_HOME;
  else process.env.CCR_HOME = prevCcr;
  process.env.PATH = prevPath;
  fs.rmSync(root, { recursive: true, force: true });
});

const accounts = [
  { id: "sub:claude", type: "subscription", provider: "claude", pool: false },
  {
    id: "a1",
    type: "api_key",
    provider: "openrouter",
    key_env: "OPENROUTER_API_KEY",
    base_url: "https://openrouter.ai/api/v1",
    pool: false,
  },
];
const ollamaOnly = {
  ollama: {
    running: true,
    models: [
      { name: "qwen3:8b", cloud: false },
      { name: "glm-x:cloud", cloud: true },
    ],
  },
  lmstudio: { running: false, models: [] },
};

test("config never contains subscription accounts or key values", () => {
  const b = ccr.buildConfig({
    accounts,
    local: ollamaOnly,
    label: "cloud-ok",
    env: { OPENROUTER_API_KEY: "sk-test-1" },
  });
  const or = b.config.Providers.find((p) => p.name === "openrouter");
  assert.equal(or.api_key, "$OPENROUTER_API_KEY");
  assert.equal(or.enabled, true);
  assert.ok(!JSON.stringify(b).includes("sk-test-1"));
  assert.ok(!JSON.stringify(b.config).includes("claude"));
  assert.ok(b.skipped.some((s) => s.id === "sub:claude"));
  assert.equal(b.config.HOST, "127.0.0.1");
  assert.equal(b.redacted, b.config);
  assert.ok(!("Router" in b.config) && !("credentials" in b.config));
  assert.deepEqual(b.config.Providers.find((p) => p.name === "ollama").models, ["qwen3:8b"]);
});

test("local-only label drops cloud providers", () => {
  const b = ccr.buildConfig({ accounts, local: ollamaOnly, label: "local-only", env: {} });
  assert.deepEqual(
    b.config.Providers.map((p) => p.name),
    ["ollama"]
  );
  assert.ok(b.skipped.some((s) => s.id === "a1" && s.reason === "yalnız yerel etiket"));
});

test("only cloud ollama models: no ollama provider", () => {
  const local = { ollama: { running: true, models: [{ name: "x:cloud", cloud: true }] } };
  const b = ccr.buildConfig({ accounts: [], local, label: "cloud-ok", env: {} });
  assert.deepEqual(b.config.Providers, []);
});

test("missing env var keeps the account and adds a warning", () => {
  const b = ccr.buildConfig({ accounts, local: {}, label: "cloud-ok", env: {} });
  assert.ok(b.config.Providers.some((p) => p.name === "openrouter"));
  assert.deepEqual(b.warnings, [{ id: "a1", reason: "key_env tanımsız" }]);
});

test("writeConfig refuses when config.sqlite exists, writes 0600 otherwise", () => {
  const built = ccr.buildConfig({ accounts: [], local: {}, label: "local-only", env: {} });
  fs.writeFileSync(path.join(ccrHome, "config.sqlite"), "");
  const r = ccr.writeConfig(built);
  assert.equal(r.written, false);
  assert.equal(r.reason, "sqlite-exists");
  assert.ok(!fs.existsSync(path.join(ccrHome, "config.json")));
  fs.rmSync(path.join(ccrHome, "config.sqlite"));
  assert.equal(ccr.writeConfig(built).written, true);
  assert.equal(fs.statSync(path.join(ccrHome, "config.json")).mode & 0o777, 0o600);
});

test("installPreview and status never execute ccr", async () => {
  const bin = path.join(root, "bin");
  const marker = path.join(root, "marker");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "ccr"), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
  process.env.PATH = bin;
  const p = ccr.installPreview();
  assert.equal(p.installed, true);
  assert.equal(p.version, null);
  assert.deepEqual(p.command, ["npm", "install", "-g", "@musistudio/claude-code-router"]);
  await ccr.status({ port: 1 });
  assert.ok(!fs.existsSync(marker));
});

test("installPreview reads the version from the package.json of the real binary", () => {
  const pkg = path.join(root, "lib", "node_modules", "@musistudio", "claude-code-router");
  fs.mkdirSync(path.join(pkg, "dist"), { recursive: true });
  fs.writeFileSync(
    path.join(pkg, "package.json"),
    JSON.stringify({ name: "@musistudio/claude-code-router", version: "9.9.9" })
  );
  fs.writeFileSync(path.join(pkg, "dist", "cli.js"), "");
  const bin = path.join(root, "bin2");
  fs.mkdirSync(bin);
  fs.symlinkSync(path.join(pkg, "dist", "cli.js"), path.join(bin, "ccr"));
  process.env.PATH = bin;
  assert.deepEqual(ccr.installPreview().version, "9.9.9");
  process.env.PATH = path.join(root, "empty");
  assert.deepEqual(ccr.installPreview(), {
    command: ["npm", "install", "-g", "@musistudio/claude-code-router"],
    installed: false,
    version: null,
  });
});

test("installRun uses the injected exec with the fixed argv", async () => {
  const calls = [];
  const r = await ccr.installRun({
    exec: async (file, args) => {
      calls.push([file, args]);
      return "added 1 package";
    },
  });
  assert.deepEqual(calls, [["npm", ["install", "-g", "@musistudio/claude-code-router"]]]);
  assert.deepEqual(r, { ok: true, output: "added 1 package" });
  const bad = await ccr.installRun({
    exec: async () => {
      throw new Error("boom");
    },
  });
  assert.equal(bad.ok, false);
});

test("status probes the gateway port over TCP", async () => {
  const s = net.createServer((c) => c.end());
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  const open = await ccr.status({ port: s.address().port });
  const { port } = s.address();
  s.close();
  await once(s, "close");
  const closed = await ccr.status({ port });
  assert.equal(open.gateway.up, true);
  assert.equal(closed.gateway.up, false);
  assert.equal(open.dir, ccrHome);
});

test("install and config routes require confirm: true", async () => {
  const http = require("node:http");
  process.env.DASHBOARD_DB_PATH = path.join(root, "dashboard.db");
  fs.rmSync(path.join(ccrHome, "config.json"), { force: true });
  const server = http.createServer(require("../index").createApp());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const post = (p, body) =>
    new Promise((resolve, reject) => {
      const data = Buffer.from(JSON.stringify(body));
      const req = http.request(
        {
          port: server.address().port,
          path: p,
          method: "POST",
          headers: { "Content-Type": "application/json", "Content-Length": data.length },
        },
        (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode));
        }
      );
      req.on("error", reject);
      req.end(data);
    });
  try {
    assert.equal(await post("/api/ccr/install", {}), 400);
    assert.equal(await post("/api/ccr/install", { confirm: "true" }), 400);
    assert.equal(await post("/api/ccr/config", {}), 400);
    assert.ok(!fs.existsSync(path.join(ccrHome, "config.json")));
  } finally {
    server.close();
  }
});
