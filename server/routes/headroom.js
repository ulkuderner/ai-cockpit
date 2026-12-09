/**
 * @file Express router for Headroom: status, start/stop of the cockpit's proxy agent and its settings.
 * @author Caglar Ulkuderner
 */

const { Router } = require("express");
const config = require("../lib/headroom/config");
const status = require("../lib/headroom/status");
const agent = require("../lib/headroom/agent");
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
    res
      .status(code)
      .json(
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
  }))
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

/** Test seam: replace deps (status, start, stop, uninstall). */
router._set = (over) => {
  for (const k of Object.keys(deps)) delete deps[k];
  Object.assign(deps, over);
};

module.exports = router;
