/**
 * @file Express router for model routing outcomes (per-link completion and loop rates), scoped to the caller's projects.
 * @author Caglar Ulkuderner
 */

const { Router } = require("express");
const routing = require("../lib/routing");
const { scopeSql } = require("../lib/scope");

const router = Router();

router.get("/outcomes", (req, res) => {
  try {
    res.json({ items: routing.summary({ scopeSql: scopeSql(req.user, "project_key") }) });
  } catch (err) {
    res.status(500).json({ error: { code: "EINTERNAL", message: err.message } });
  }
});

module.exports = router;
