/**
 * @file Express router for AI Cockpit community work: shared GitHub Issues task board, claim/release, PR preview and PR creation (see server/lib/community.js).
 * @author Caglar Ulkuderner
 */

const { Router } = require("express");
const community = require("../lib/community");
const { assertCwdAllowed, canSeeBoard } = require("../lib/scope");
const { canApprove } = require("../lib/permissions");

const router = Router();

// Writes here reach GitHub/GitLab and git. Requiring a JSON body type forces a CORS preflight,
// so another site cannot fire them through the browser when no dashboard token is set.
router.use((req, res, next) => {
  if (req.method === "GET" || req.method === "HEAD" || req.is("application/json")) return next();
  res.status(415).json({ error: "JSON istek bekleniyor" });
});

// Board data belongs to the board's project: a user without it gets 404, not an empty board.
// /config is ayar:yaz (unrestricted users only); /dirs is checked per path below.
router.use((req, res, next) => {
  if (req.path === "/config" || req.path === "/dirs") return next();
  const cfg = community.readConfig();
  if (cfg && !canSeeBoard(req.user, cfg))
    return res.status(404).json({ error: "Topluluk deposu bulunamadı" });
  next();
});

const wrap = (fn) => async (req, res) => {
  try {
    res.json(await fn(req));
  } catch (err) {
    res.status(err.status || 502).json({ error: err.message });
  }
};

function config() {
  const cfg = community.readConfig();
  if (!cfg) throw Object.assign(new Error("Topluluk deposu ayarlanmadı"), { status: 404 });
  return cfg;
}

function issueNumber(req) {
  const n = Number.parseInt(req.params.number, 10);
  if (!Number.isInteger(n) || n <= 0)
    throw Object.assign(new Error("Geçersiz issue numarası"), { status: 400 });
  return n;
}

router.get("/config", (_req, res) => res.json(community.readConfig() || null));

// Body: { provider: "github"|"gitlab"|"local", localPath, repo?, label?, host? (GitLab), planFile? (local: required; hosted: optional, for plan sync), staleHours? (1-168, default 4) }
router.put(
  "/config",
  wrap(async (req) => {
    const b = req.body || {};
    const provider = String(b.provider || "github");
    const staleHours = b.staleHours == null || b.staleHours === "" ? 4 : Number(b.staleHours);
    const cfg = {
      ...(provider === "local"
        ? {
            provider,
            localPath: String(b.localPath || "").trim(),
            planFile: String(b.planFile || "").trim(),
          }
        : {
            provider,
            repo: String(b.repo || "").trim(),
            localPath: String(b.localPath || "").trim(),
            label: String(b.label || "cockpit-task").trim(),
            ...(provider === "gitlab" && b.host ? { host: String(b.host).trim() } : {}),
            ...(b.planFile ? { planFile: String(b.planFile).trim() } : {}),
          }),
      staleHours,
      ...(b.worktrunk !== undefined ? { worktrunk: b.worktrunk } : {}),
      ...(b.worktrunkHooks !== undefined ? { worktrunkHooks: b.worktrunkHooks } : {}),
      ...(b.reviewModel !== undefined ? { reviewModel: b.reviewModel } : {}),
    };
    community.validateConfig(cfg);
    // Saving settings must not drop local claims and their handover notes.
    const prev = community.readConfig();
    if (prev?.claims && prev.localPath === cfg.localPath) cfg.claims = prev.claims;
    community.writeConfig(cfg);
    return cfg;
  })
);

router.get(
  "/members",
  wrap(() => community.members(config()))
);
router.get(
  "/dirs",
  wrap(async (req) => {
    const p = typeof req.query.path === "string" ? req.query.path : "";
    assertCwdAllowed(req.user, p || require("os").homedir());
    return community.listDirs(p);
  })
);
router.get(
  "/board",
  wrap(async (req) => {
    const cfg = config();
    let liveCwds = [];
    try {
      // Lazy require keeps this router importable without opening the dashboard
      // DB, and the board still loads when the center is closed or unreachable.
      const { db } = require("../db");
      liveCwds = db
        .prepare("SELECT cwd FROM sessions WHERE status = 'active'")
        .all()
        .map((r) => r.cwd)
        .filter(Boolean);
    } catch {
      liveCwds = [];
    }
    const b = await community.board(cfg, liveCwds);
    // ?owner=me: tasks have no owner of their own; mine = a session of mine is bound to the task,
    // or I am an assignee (git username). Unbound + unassigned tasks are hidden.
    if (req.query.owner === "me" && req.user?.id) {
      const { taskNumbersTouchedBy } = require("../lib/task-cost");
      const bound = taskNumbersTouchedBy(
        require("../db").db,
        b.tasks.map((t) => community.taskScope(cfg, t.number)),
        req.user.id
      );
      return community.mineBoard(b, bound, req.user.git_username);
    }
    return b;
  })
);
// Plan sync: GET only previews what would be created/updated; POST is the one
// route besides claim/release/PR that writes outside the machine.
router.get(
  "/plan-sync",
  wrap(() => community.planSyncPreview(config()))
);
router.post(
  "/plan-sync",
  wrap(() => community.planSync(config()))
);
router.get(
  "/tasks/:number/cost",
  wrap((req) =>
    require("../lib/task-cost").taskCost(
      require("../db").db,
      community.taskScope(config(), issueNumber(req))
    )
  )
);
router.post(
  "/tasks/:number/claim",
  wrap((req) => community.claim(config(), issueNumber(req)))
);
router.post(
  "/tasks/:number/release/preview",
  wrap((req) =>
    community.releasePreview(config(), issueNumber(req), String((req.body || {}).note || ""))
  )
);
router.post(
  "/tasks/:number/release",
  wrap((req) => community.release(config(), issueNumber(req), String((req.body || {}).note || "")))
);
router.get(
  "/tasks/:number/pr",
  wrap((req) => community.prPreview(config(), issueNumber(req)))
);
router.post(
  "/tasks/:number/pr",
  wrap((req) => community.openPr(config(), issueNumber(req)))
);
// Task review: a read-only agent reads the task branch; the comment is written only after preview + confirm.
const bad = (m) => Object.assign(new Error(m), { status: 400 });
router.get(
  "/tasks/:number/review",
  wrap((req) => {
    const cfg = config();
    const { label, explicit } = require("../lib/repo-label").getLabel(cfg.localPath);
    return { record: community.readReview(cfg, issueNumber(req)), label, explicit };
  })
);
router.post(
  "/tasks/:number/review",
  wrap((req) => {
    const { reviewer } = req.body || {};
    if (reviewer !== undefined && !["claude", "codex", "ollama"].includes(reviewer))
      throw bad("Geçersiz inceleyici");
    return community.reviewTask(config(), issueNumber(req), { preferred: reviewer });
  })
);
router.get(
  "/tasks/:number/review/comment",
  wrap((req) => community.reviewPreview(config(), issueNumber(req)))
);
router.post(
  "/tasks/:number/review/post",
  wrap((req) => {
    const ref = String((req.body || {}).ref ?? "").trim();
    if (!ref) throw bad("İnceleme adresi boş olamaz");
    return community.postReview(config(), issueNumber(req), ref);
  })
);
router.post(
  "/tasks/:number/review/decision",
  wrap((req) => {
    const { decision } = req.body || {};
    // A review record has no owner: like an unowned run, only admin and lead decide.
    if (!canApprove(req.user, null))
      throw Object.assign(new Error("Bu kararı yalnız yönetici ya da ekip lideri verebilir"), {
        status: 403,
      });
    if (!["approve", "reject"].includes(decision)) throw bad("Karar approve ya da reject olmalı");
    return community.decideReview(config(), issueNumber(req), decision);
  })
);
router.get(
  "/tasks/:number/complete",
  wrap((req) => community.completePreview(config(), issueNumber(req)))
);
router.post(
  "/tasks/:number/complete",
  wrap((req) => community.complete(config(), issueNumber(req)))
);

module.exports = router;
