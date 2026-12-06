/**
 * @file Express router for model accounts (registry) and local model discovery.
 * @author Caglar Ulkuderner
 */

const { Router } = require("express");
const registry = require("../lib/model-registry");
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

module.exports = router;
