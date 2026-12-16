/**
 * @file ag-ui.js
 * @description POST /api/hooks/ag-ui/events: AG-UI event intake (K5). Mounted under /api/hooks, so the
 *   hook token guards it when one is set, and the loopback bind does otherwise.
 * @author Caglar Ulkuderner
 */
const { Router } = require("express");
const { db } = require("../db");
const { ingest } = require("../lib/ag-ui");
const { cwdAllowed, scopeFor } = require("../lib/scope");

const router = Router();

router.post("/events", (req, res) => {
  // A per-user agent token acts only inside its owner's projects; a restricted owner may only
  // resume interrupts of the project it reports from.
  const agent = req.agentUser;
  if (agent && !cwdAllowed(agent, req.body?.cwd))
    return res.status(404).json({ error: { code: "ENOTFOUND", message: "proje bulunamadı" } });
  try {
    res.json(ingest(db, req.body, { sameProjectOnly: !!(agent && scopeFor(agent)) }));
  } catch (err) {
    if (err.status === 400)
      return res.status(400).json({ error: { code: "EBADREQUEST", message: err.message } });
    res.status(500).json({ error: { code: "EINTERNAL", message: "AG-UI olayları kaydedilemedi" } });
  }
});

module.exports = router;
