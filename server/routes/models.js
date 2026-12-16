/**
 * @file Express router for model accounts (registry) and local model discovery.
 * @author Caglar Ulkuderner
 */

const { Router } = require("express");
const fs = require("fs");
const path = require("path");
const registry = require("../lib/model-registry");
const repoLabel = require("../lib/repo-label");
const { __sameOriginGuard } = require("./run");

const routing = require("../lib/routing");

const router = Router();

const wrap = (fn) => (req, res) => {
  try {
    res.json(fn(req) ?? { ok: true });
  } catch (err) {
    const status = err.status || 500;
    res.status(status).json({
      error: { code: status === 500 ? "EINTERNAL" : "EBADREQUEST", message: err.message },
    });
  }
};

router.get(
  "/accounts",
  wrap(() => registry.listAccounts())
);
router.post(
  "/accounts",
  __sameOriginGuard,
  wrap((req) => registry.addAccount(req.body))
);
router.put(
  "/accounts/:id/pool",
  __sameOriginGuard,
  wrap((req) => registry.setPool(req.params.id, req.body?.pool))
);
router.delete(
  "/accounts/:id",
  __sameOriginGuard,
  wrap((req) => registry.removeAccount(req.params.id))
);

router.get("/routing", async (_req, res) => {
  try {
    res.json({ config: routing.getConfig(), local: await routing.localStatus() });
  } catch (err) {
    res.status(500).json({ error: { code: "EINTERNAL", message: err.message } });
  }
});
router.put(
  "/routing",
  __sameOriginGuard,
  wrap((req) => routing.setConfig(req.body))
);

router.get("/local", async (_req, res) => {
  res.json(await require("../lib/local-models").discoverAll());
});

const dirOf = (cwd) => {
  if (
    typeof cwd !== "string" ||
    !path.isAbsolute(cwd) ||
    !fs.existsSync(cwd) ||
    !fs.statSync(cwd).isDirectory()
  )
    throw Object.assign(new Error("cwd mevcut bir dizin olmalı"), { status: 400 });
  return cwd;
};

router.get(
  "/repo-label",
  wrap((req) => ({
    ...repoLabel.getLabel(dirOf(req.query.cwd)),
    enforceUnlabeled: repoLabel.enforceUnlabeled(),
  }))
);
router.put(
  "/repo-label",
  __sameOriginGuard,
  wrap((req) => repoLabel.setLabel(dirOf(req.body?.cwd), req.body?.label))
);
router.put(
  "/settings",
  __sameOriginGuard,
  wrap((req) => repoLabel.setEnforceUnlabeled(req.body?.enforceUnlabeled))
);

// /api/ccr: gateway status, install and config. ccr itself is never executed here except the confirmed install.
const ccr = Router();
const labelOf = (cwd) => (cwd ? repoLabel.getLabel(dirOf(cwd)).label : "local-only");
const needConfirm = (req) => {
  if (req.body?.confirm !== true)
    throw Object.assign(new Error("confirm: true gerekli"), { status: 400 });
};
const buildFor = async (cwd) =>
  require("../lib/ccr").buildConfig({
    accounts: registry.listAccounts(),
    local: await require("../lib/local-models").discoverAll(),
    label: labelOf(cwd),
  });
const wrapAsync = (fn) => async (req, res) => {
  try {
    res.json((await fn(req)) ?? { ok: true });
  } catch (err) {
    const status = err.status || 500;
    res.status(status).json({
      error: { code: status === 500 ? "EINTERNAL" : "EBADREQUEST", message: err.message },
    });
  }
};

ccr.get(
  "/status",
  wrapAsync(() => require("../lib/ccr").status())
);
ccr.get(
  "/logs",
  wrap(() => require("../lib/ccr").readRequestLogs())
);
ccr.get(
  "/install/preview",
  wrap(() => require("../lib/ccr").installPreview())
);
ccr.post(
  "/install",
  __sameOriginGuard,
  wrapAsync((req) => {
    needConfirm(req);
    return require("../lib/ccr").installRun();
  })
);
ccr.post(
  "/config/preview",
  __sameOriginGuard,
  wrapAsync(async (req) => {
    const b = await buildFor(req.body?.cwd);
    const ccrLib = require("../lib/ccr");
    const writable = !fs.existsSync(path.join(ccrLib.ccrDir(), "config.sqlite"));
    return { redacted: b.redacted, skipped: b.skipped, warnings: b.warnings, writable };
  })
);
ccr.post(
  "/config",
  __sameOriginGuard,
  wrapAsync(async (req) => {
    needConfirm(req);
    return require("../lib/ccr").writeConfig(await buildFor(req.body?.cwd));
  })
);

module.exports = router;
module.exports.ccr = ccr;
