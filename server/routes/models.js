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

module.exports = router;
