/**
 * @file Express router for AI Cockpit live telemetry: token throughput, cache hit rate and caching savings (see server/lib/telemetry.js).
 * @author Caglar Ulkuderner
 */

const { Router } = require("express");
const telemetry = require("../lib/telemetry");
const { scopeFor, scopeSql } = require("../lib/scope");

const router = Router();

router.get("/", (req, res) =>
  res.json(scopeFor(req.user) ? telemetry.scopedReport(scopeSql(req.user)) : telemetry.report())
);

module.exports = router;
