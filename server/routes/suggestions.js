/**
 * @file Express router for suggestion cards: list the current ones and dismiss one (nothing is ever applied here).
 * @author Caglar Ulkuderner
 */
const { Router } = require("express");
const inputs = require("../lib/suggestions/inputs");
const store = require("../lib/suggestions/store");
const { __sameOriginGuard } = require("./run");
const { canSeeBoard } = require("../lib/scope");
const community = require("../lib/community");

// Board tasks and review findings belong to the board's project; hide them outside its scope.
const scopedDeps = (user) =>
  canSeeBoard(user, community.readConfig()) ? {} : { tasks: [], findings: [] };

const router = Router();
let collectImpl = inputs.collect;
/** Tests inject facts here; no argument restores the real sources. */
router._setCollect = (fn) => {
  collectImpl = fn || inputs.collect;
};

router.get("/", async (req, res) => {
  try {
    const items = inputs.evaluate(await collectImpl(scopedDeps(req.user)));
    res.json({ items, history: store.history() });
  } catch {
    res.json({ items: [], history: [] });
  }
});

router.post("/dismiss", __sameOriginGuard, async (req, res) => {
  const { id, signature } = req.body || {};
  if (typeof id !== "string" || !id || typeof signature !== "string" || !signature)
    return res.status(400).json({ error: "id ve signature gerekli" });
  let card;
  try {
    card = inputs
      .produce(await collectImpl(scopedDeps(req.user)))
      .find((s) => s.id === id && s.signature === signature);
  } catch {}
  if (!card) return res.status(404).json({ error: "Öneri bulunamadı" });
  store.dismiss(card);
  res.json({ ok: true });
});

module.exports = router;
