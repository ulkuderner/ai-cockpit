/**
 * @file Tests for the read-only review runners (Claude, Codex, Ollama) using injected fakes only.
 * @author Caglar Ulkuderner
 */

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const r = require("../lib/reviewer");

const OK = '{"verdict":"temiz","summary":"","findings":[]}';

test("review argv is read-only for both CLIs", () => {
  const c = r.buildReviewArgv("claude", { prompt: "-x", cwd: "/w" });
  assert.deepEqual(c.slice(c.indexOf("--tools"), c.indexOf("--tools") + 2), [
    "--tools",
    "Read,Grep,Glob",
  ]);
  assert.ok(c.includes("dontAsk") && c.includes("--strict-mcp-config"));
  assert.deepEqual(c.slice(c.indexOf("--setting-sources"), c.indexOf("--setting-sources") + 2), [
    "--setting-sources",
    "",
  ]);
  assert.deepEqual(c.slice(-2), ["--", "-x"]);
  const x = r.buildReviewArgv("codex", {
    prompt: "p",
    cwd: "/w",
    schemaFile: "/t/s.json",
    outFile: "/t/o.txt",
  });
  assert.deepEqual(x.slice(x.indexOf("-s"), x.indexOf("-s") + 2), ["-s", "read-only"]);
  assert.deepEqual(x.slice(-2), ["--", "p"]);
  for (const a of [c, x])
    for (const bad of ["acceptEdits", "bypassPermissions", "workspace-write", "danger-full-access"])
      assert.ok(!a.includes(bad));
  assert.ok(
    !c.some((a) => a.startsWith("--dangerously")) && !x.some((a) => a.startsWith("--dangerously"))
  );
});

test("runReview(claude) reads result and cost from the json envelope and closes stdin", async () => {
  let ended = false;
  let seen;
  const exec = (bin, args, opts, cb) => {
    seen = { bin, opts };
    cb(null, JSON.stringify({ result: OK, total_cost_usd: 0.03 }), "");
    return { stdin: { end: () => (ended = true) } };
  };
  const out = await r.runReview({ reviewer: "claude", prompt: "p", cwd: "/w", exec });
  assert.equal(out.costUsd, 0.03);
  assert.equal(r.parseReview(out.text).ok, true);
  assert.equal(ended, true);
  assert.equal(seen.bin, "claude");
  assert.equal(seen.opts.cwd, "/w");
  assert.equal(seen.opts.maxBuffer, 16 * 1024 * 1024);
});

test("runReview maps timeouts to 504 and other exec errors to 502 without leaking the prompt", async () => {
  const failing = (err) => (bin, args, opts, cb) => cb(err, "", "");
  await assert.rejects(
    r.runReview({
      reviewer: "claude",
      prompt: "SECRET-DIFF",
      cwd: "/w",
      exec: failing(Object.assign(new Error("t"), { killed: true, signal: "SIGTERM" })),
    }),
    (e) => e.status === 504
  );
  await assert.rejects(
    r.runReview({
      reviewer: "claude",
      prompt: "SECRET-DIFF",
      cwd: "/w",
      exec: failing(new Error("boom SECRET-DIFF")),
    }),
    (e) => e.status === 502 && !e.message.includes("SECRET-DIFF")
  );
  await assert.rejects(
    r.runReview({
      reviewer: "claude",
      prompt: "p",
      cwd: "/w",
      exec: (b, a, o, cb) => cb(null, "not json", ""),
    }),
    (e) => e.status === 502
  );
});

test("runReview(codex) reads the -o file and removes its temp dir", async () => {
  let dir;
  const exec = (bin, args, opts, cb) => {
    const outFile = args[args.indexOf("-o") + 1];
    const schemaFile = args[args.indexOf("--output-schema") + 1];
    dir = require("path").dirname(outFile);
    assert.ok(fs.existsSync(schemaFile));
    fs.writeFileSync(outFile, OK);
    cb(null, "", "");
  };
  const out = await r.runReview({ reviewer: "codex", prompt: "p", cwd: "/w", exec });
  assert.equal(out.text, OK);
  assert.equal(out.costUsd, null);
  assert.equal(fs.existsSync(dir), false);
  const timeout = (b, args, o, cb) => {
    dir = require("path").dirname(args[args.indexOf("-o") + 1]);
    cb(Object.assign(new Error("t"), { killed: true }), "", "");
  };
  await assert.rejects(
    r.runReview({ reviewer: "codex", prompt: "p", cwd: "/w", exec: timeout }),
    (e) => e.status === 504
  );
  assert.equal(fs.existsSync(dir), false);
});

test("runReview(ollama) posts to loopback with redirect:error and reads message.content", async () => {
  let call;
  const fetchImpl = async (url, opts) => {
    call = { url, opts };
    return { ok: true, json: async () => ({ message: { content: OK } }) };
  };
  const out = await r.runReview({
    reviewer: "ollama",
    prompt: "p",
    cwd: "/w",
    model: "qwen3.6:8b",
    fetchImpl,
  });
  assert.equal(out.text, OK);
  assert.equal(call.url, "http://127.0.0.1:11434/api/chat");
  assert.equal(call.opts.redirect, "error");
  assert.ok(call.opts.signal);
  const body = JSON.parse(call.opts.body);
  assert.equal(body.stream, false);
  assert.equal(body.model, "qwen3.6:8b");
  await assert.rejects(
    r.runReview({ reviewer: "ollama", prompt: "p", cwd: "/w", fetchImpl }),
    (e) => e.status === 400
  );
  await assert.rejects(
    r.runReview({ reviewer: "ollama", prompt: "p", cwd: "/w", model: "glm-5.3:cloud", fetchImpl }),
    (e) => e.status === 409
  );
  await assert.rejects(
    r.runReview({
      reviewer: "ollama",
      prompt: "p",
      cwd: "/w",
      model: "q",
      fetchImpl: async () => {
        throw new Error("ECONNREFUSED");
      },
    }),
    (e) => e.status === 502
  );
  await assert.rejects(
    r.runReview({
      reviewer: "ollama",
      prompt: "p",
      cwd: "/w",
      model: "q",
      fetchImpl: async () => {
        throw Object.assign(new Error("t"), { name: "TimeoutError" });
      },
    }),
    (e) => e.status === 504
  );
});

test("ollama: picks a qwen tag, 502 when none or unreachable, never a cloud tag", async () => {
  const tags = (names) => async () => ({
    ok: true,
    json: async () => ({ models: names.map((name) => ({ name })) }),
  });
  assert.equal(
    await r.ollamaModel({ fetchImpl: tags(["glm-5.3:cloud", "qwen3.6:latest"]) }),
    "qwen3.6:latest"
  );
  await assert.rejects(
    r.ollamaModel({ fetchImpl: tags(["glm-5.3:cloud"]) }),
    (e) => e.status === 502
  );
  await assert.rejects(
    r.ollamaModel({
      fetchImpl: async () => {
        throw new Error("ECONNREFUSED");
      },
    }),
    (e) => e.status === 502
  );
  assert.equal(await r.ollamaModel({ configured: "qwen3.6:8b" }), "qwen3.6:8b");
  assert.equal(
    await r.ollamaModel({
      fetchImpl: tags(["qwen3.8:27b", "qwen3-coder-next:cloud", "qwen3-coder-next:latest"]),
    }),
    "qwen3-coder-next:latest"
  );
  assert.equal(
    await r.ollamaModel({ fetchImpl: tags(["qwen3.6:cloud", "qwen3.6:8b"]) }),
    "qwen3.6:8b"
  );
  assert.equal(await r.ollamaModel({ fetchImpl: tags(["qwen3-cloud", "qwen3:8b"]) }), "qwen3:8b");
  await assert.rejects(
    r.ollamaModel({ fetchImpl: tags(["qwen3.6:cloud"]) }),
    (e) => e.status === 502
  );
  await assert.rejects(r.ollamaModel({ configured: "glm-5.3:cloud" }), (e) => e.status === 409);
  let opts;
  await r.ollamaModel({
    fetchImpl: async (u, o) => (
      (opts = o),
      { ok: true, json: async () => ({ models: [{ name: "qwen3:8b" }] }) }
    ),
  });
  assert.equal(opts.redirect, "error");
  assert.ok(opts.signal);
});

test("runReview(claude) prefers structured_output and rejects an error envelope", async () => {
  const envelope = (o) => (bin, args, opts, cb) => cb(null, JSON.stringify(o), "");
  const out = await r.runReview({
    reviewer: "claude",
    prompt: "p",
    cwd: "/w",
    exec: envelope({
      result: "serbest metin",
      structured_output: { verdict: "bulgu", summary: "s", findings: [] },
      total_cost_usd: 0.1,
    }),
  });
  assert.equal(r.parseReview(out.text).review.verdict, "bulgu");
  await assert.rejects(
    r.runReview({ reviewer: "claude", prompt: "p", cwd: "/w", exec: envelope({ is_error: true }) }),
    (e) => e.status === 502
  );
});

test("the reviewer child gets an allowlisted environment without tokens or cloud credentials", async () => {
  const fake = {
    PATH: "/bin",
    HOME: "/h",
    LC_ALL: "tr_TR.UTF-8",
    GH_TOKEN: "x",
    AWS_SECRET_ACCESS_KEY: "y",
    ANTHROPIC_API_KEY: "z",
    DASHBOARD_API_TOKEN: "t",
    GIT_DIR: "/r/.git",
    CODEX_HOME: "/c",
    CLAUDE_CONFIG_DIR: "/cc",
  };
  assert.deepEqual(r.reviewEnv("claude", fake, { oauth: true, accounts: [] }), {
    PATH: "/bin",
    HOME: "/h",
    LC_ALL: "tr_TR.UTF-8",
    CLAUDE_CONFIG_DIR: "/cc",
  });
  assert.equal(r.reviewEnv("codex", fake, { oauth: true, accounts: [] }).CODEX_HOME, "/c");
  process.env.GH_TOKEN_REVIEW_TEST = "leak";
  let seen;
  const exec = (bin, args, opts, cb) => {
    seen = opts.env;
    cb(null, JSON.stringify({ result: "{}" }), "");
  };
  try {
    await r.runReview({ reviewer: "claude", prompt: "p", cwd: "/w", exec });
  } finally {
    delete process.env.GH_TOKEN_REVIEW_TEST;
  }
  assert.equal("GH_TOKEN_REVIEW_TEST" in seen, false);
  assert.ok(seen.PATH);
});

test("a CLI without a subscription login gets its own API key, from the registered account first", () => {
  const env = {
    PATH: "/bin",
    ANTHROPIC_API_KEY: "native",
    MY_CLAUDE_KEY: "registered",
    GH_TOKEN: "x",
  };
  const acc = [{ type: "api_key", provider: "Anthropic", key_env: "MY_CLAUDE_KEY" }];
  const out = r.reviewEnv("claude", env, { oauth: false, accounts: acc });
  assert.equal(out.ANTHROPIC_API_KEY, "registered");
  assert.equal("MY_CLAUDE_KEY" in out, false);
  assert.equal("GH_TOKEN" in out, false);
  // No registered account: the CLI's own variable.
  assert.equal(
    r.reviewEnv("claude", env, { oauth: false, accounts: [] }).ANTHROPIC_API_KEY,
    "native"
  );
  // Another provider's account is never used.
  const other = [{ type: "api_key", provider: "openai", key_env: "MY_CLAUDE_KEY" }];
  assert.equal(
    r.reviewEnv("claude", { MY_CLAUDE_KEY: "k" }, { oauth: false, accounts: other })
      .ANTHROPIC_API_KEY,
    undefined
  );
});

test("codex reads the key as CODEX_API_KEY, falling back to OPENAI_API_KEY", () => {
  const out = r.reviewEnv("codex", { OPENAI_API_KEY: "sk-o" }, { oauth: false, accounts: [] });
  assert.equal(out.CODEX_API_KEY, "sk-o");
  assert.equal("OPENAI_API_KEY" in out, false);
});

test("with a subscription login no API key is passed, so reviews never bill the API", () => {
  const env = { ANTHROPIC_API_KEY: "a", CODEX_API_KEY: "c" };
  assert.equal(
    r.reviewEnv("claude", env, { oauth: true, accounts: [] }).ANTHROPIC_API_KEY,
    undefined
  );
  assert.equal(r.reviewEnv("codex", env, { oauth: true, accounts: [] }).CODEX_API_KEY, undefined);
  assert.deepEqual(r.reviewEnv("ollama", env, { oauth: false, accounts: [] }), {});
});

test("subscription login is read from the config dirs the env points at", () => {
  const os = require("os");
  const path = require("path");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "rev-login-"));
  try {
    const env = { HOME: home, ANTHROPIC_API_KEY: "a", CODEX_API_KEY: "c" };
    const auth = { accounts: [] };
    assert.equal(r.reviewEnv("claude", env, auth).ANTHROPIC_API_KEY, "a");
    fs.writeFileSync(path.join(home, ".claude.json"), JSON.stringify({ oauthAccount: { id: 1 } }));
    assert.equal(r.reviewEnv("claude", env, auth).ANTHROPIC_API_KEY, undefined);
    fs.mkdirSync(path.join(home, ".codex"));
    fs.writeFileSync(
      path.join(home, ".codex", "auth.json"),
      JSON.stringify({ OPENAI_API_KEY: "x" })
    );
    assert.equal(r.reviewEnv("codex", env, auth).CODEX_API_KEY, "c");
    fs.writeFileSync(path.join(home, ".codex", "auth.json"), JSON.stringify({ tokens: { a: 1 } }));
    assert.equal(r.reviewEnv("codex", env, auth).CODEX_API_KEY, undefined);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
