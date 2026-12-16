/**
 * @file Express router for the read-only memory map: instruction and memory files agents load, their size and read counts (see server/lib/memory-map.js).
 * @author Caglar Ulkuderner
 */

const { Router } = require("express");
const { db } = require("../db");
const memoryMap = require("../lib/memory-map");

const router = Router();

router.get("/", (req, res) =>
  res.json(memoryMap.scan(db, { days: req.query.days, user: req.user }))
);

module.exports = router;
