/**
 * @file Express router for the read-only memory map: instruction and memory files agents load, their size and read counts (see server/lib/memory-map.js).
 * @author Caglar Ulkuderner
 */

const { Router } = require("express");
const { db } = require("../db");
const memoryMap = require("../lib/memory-map");
const { scopeSql } = require("../lib/scope");

const router = Router();

router.get("/", (req, res) =>
  res.json(memoryMap.scan(db, { days: req.query.days, scope: scopeSql(req.user, "project_key") }))
);

module.exports = router;
