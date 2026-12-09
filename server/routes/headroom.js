/**
 * @file Express router for Headroom: status, start/stop of the cockpit's proxy agent and its settings.
 * @author Caglar Ulkuderner
 */

const { Router } = require("express");
const config = require("../lib/headroom/config");
const status = require("../lib/headroom/status");
const agent = require("../lib/headroom/agent");
const savings = require("../lib/headroom/savings");
const { cli } = require("../lib/headroom/cli");
const learn = require("../lib/headroom/learn");
const globalRouting = require("../lib/headroom/global-routing");
const addons = require("../lib/headroom/addons");
const { __sameOriginGuard } = require("./run");

const router = Router();
const deps = {};
const dep = (name, fallback) => deps[name] || fallback;

/** Async handler; errors carry `status` and an optional JSON `body`. */
const wrap = (fn) => async (req, res) => {
  try {
    res.json((await fn(req)) ?? { ok: true });
  } catch (err) {
    const code = err.status || 500;
    res.status(code).json(
      err.body || {
        error: { code: code === 500 ? "EINTERNAL" : "EBADREQUEST", message: err.message },
      }
    );
  }
};
const badRequest = (fn) => (req) => {
  try {
    return fn(req);
  } catch (err) {
    throw Object.assign(err, { status: err.status || 400 });
  }
};

router.get(
  "/status",
  wrap(async () => ({
    ...(await dep("status", status.get)()),
    installed: agent.installed(),
    agentFile: agent.plistPath(),
    config: config.read(),
    routingPlan: globalRouting.plan(),
    routingEvent: globalRouting.lastEvent(),
  }))
);
router.get(
  "/addons",
  wrap(() => addons.list())
);
router.post(
  "/addons/:id/install",
  __sameOriginGuard,
  wrap((req) =>
    addons.install(String(req.params.id), {
      confirm: req.body?.confirm === true,
      ...(deps.addonExec ? { execImpl: deps.addonExec } : {}),
    })
  )
);
router.post(
  "/routing",
  __sameOriginGuard,
  wrap((req) =>
    req.body?.on === true
      ? globalRouting.enable({
          confirm: req.body?.confirm === true,
          ...(deps.routingHealth ? { health: deps.routingHealth } : {}),
          ...(deps.routingOwner ? { owner: deps.routingOwner } : {}),
        })
      : globalRouting.disable()
  )
);
router.post(
  "/start",
  __sameOriginGuard,
  wrap((req) => dep("start", agent.start)({ confirm: req.body?.confirm === true }))
);
router.post(
  "/stop",
  __sameOriginGuard,
  wrap(() => dep("stop", agent.stop)())
);
router.post(
  "/uninstall",
  __sameOriginGuard,
  wrap(() => dep("uninstall", agent.uninstall)())
);
router.get(
  "/config",
  wrap(() => config.read())
);
router.patch("/config", __sameOriginGuard, wrap(badRequest((req) => config.write(req.body))));

// The audit reads transcripts: pass counts and byte totals through, drop any string (paths, snippets).
function numbersOnly(obj, depth = 0) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
    else if (depth === 0 && v && typeof v === "object" && !Array.isArray(v))
      out[k] = numbersOnly(v, 1);
  }
  return out;
}

// learn writes into the project's CLAUDE.local.md: accept only an existing absolute directory.
function projectDir(p) {
  const fs = require("fs");
  const path = require("path");
  if (
    typeof p !== "string" ||
    !path.isAbsolute(p) ||
    !fs.existsSync(p) ||
    !fs.statSync(p).isDirectory()
  ) {
    const e = new Error("geçersiz proje");
    e.status = 400;
    throw e;
  }
  return learn.mainRepo(p);
}
router.post(
  "/learn",
  __sameOriginGuard,
  wrap(async (req) => {
    const r = await dep("learn", learn).dryRun({ project: projectDir(req.body?.project) });
    learn.remember(r);
    return r;
  })
);
router.post(
  "/learn/apply",
  __sameOriginGuard,
  wrap(async (req) =>
    dep("learn", learn).apply({
      project: projectDir(req.body?.project),
      confirm: req.body?.confirm === true,
      signature: req.body?.signature,
    })
  )
);

const RANGES = { "7d": 7, "30d": 30, "90d": 90 };
router.get(
  "/savings",
  wrap(async (req) => {
    const stats = await dep("fetchStats", savings.fetchStats)();
    if (!stats) return { available: false };
    const days = RANGES[req.query.range] || 30;
    const daily = savings.dailyDeltas(savings.dailyRows(require("../db").db, days));
    return { available: true, ...savings.summarize(stats), daily };
  })
);
router.get(
  "/activity",
  wrap(async () => {
    const stats = await dep("fetchStats", savings.fetchStats)();
    return stats ? { available: true, requests: savings.activity(stats) } : { available: false };
  })
);
router.get(
  "/audit-reads",
  wrap(async () => {
    const r = await dep("cli", cli)(["audit-reads", "--format", "json"]);
    if (!r.available) return r;
    if (r.error) return { available: true, error: "failed" };
    try {
      return { available: true, report: numbersOnly(JSON.parse(r.stdout)) };
    } catch {
      return { available: true, error: "failed" };
    }
  })
);
router.get(
  "/output-savings",
  wrap(async () => {
    const r = await dep("cli", cli)(["output-savings"]);
    if (!r.available) return r;
    return r.error
      ? { available: true, error: "failed" }
      : { available: true, text: r.stdout.trim() };
  })
);

/** Test seam: replace deps (status, start, stop, uninstall). */
router._set = (over) => {
  for (const k of Object.keys(deps)) delete deps[k];
  Object.assign(deps, over);
};

module.exports = router;
