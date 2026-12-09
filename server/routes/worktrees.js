/**
 * @file Express router for the worktree panel: list known repos' worktrees, remove a clean merged one.
 * @author Caglar Ulkuderner
 */
const { Router } = require("express");
const { db } = require("../db");
const worktrees = require("../lib/worktrees");
const { __sameOriginGuard } = require("./run");

const router = Router();

const wrap = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    // Unexpected errors may carry local paths: only deliberate failures show their message.
    res.status(err.status || 500).json({
      error: err.status
        ? { code: err.code, message: err.message }
        : { code: "INTERNAL", message: "Sunucu hatası" },
    });
  }
};

router.get(
  "/",
  wrap(async (req, res) => res.json({ repos: await worktrees.listAll(db) }))
);

router.post(
  "/remove",
  __sameOriginGuard,
  wrap(async (req, res) => res.json(await worktrees.remove(db, req.body?.path)))
);

module.exports = router;
