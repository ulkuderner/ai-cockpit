/**
 * @file permissions.js
 * @description Roles, permissions and the deny-by-default route-permission table.
 */

const PERMISSIONS = [
  "veri:oku",
  "proje:tumu",
  "kosu:baslat",
  "onay:ver",
  "token:kendi",
  "ayar:yaz",
  "kullanici:yonet",
];

const ROLE_PERMISSIONS = Object.fromEntries(
  Object.entries({
    admin: [...PERMISSIONS, "onay:kendi"],
    lead: ["veri:oku", "proje:tumu", "kosu:baslat", "onay:ver", "token:kendi", "onay:kendi"],
    // No "onay:ver": members may approve only their own runs (Task 9 enforces it in the handler).
    member: ["veri:oku", "kosu:baslat", "token:kendi", "onay:kendi"],
    viewer: ["veri:oku"],
  }).map(([k, v]) => [k, Object.freeze(v)])
);

const can = (user, perm) => !!user && (ROLE_PERMISSIONS[user.role] || []).includes(perm);

// First match wins; no match -> 403 ENOROUTEPERM (deny by default). perm null = no user
// permission needed (hook ingestion has its own guard, /auth and docs are public).
// "onay:kendi" is held by admin, lead and member: the middleware only lets them reach the
// approval routes, and the handler (Task 9) restricts a member to their own run.
const row = (method, re, perm) => ({ method, pattern: new RegExp(`^/api/${re}(?:/|$)`), perm });
const AYAR =
  "settings|pricing|models|ccr|alerts|webhooks|cc-config|codex-config|remote-sources|import|updates|metrics";
const READ =
  "sessions|agents|events|stats|analytics|workflows|push|limits|headroom|plan|decisions|flows|worktrees|telemetry|community|suggestions|prices|dispatches|rereads|memory-map|run|routing";
const START = "run|flows|dispatches|community|plan|worktrees|sessions|agents|suggestions";
const ROUTE_TABLE = [
  row("*", "hooks", null),
  row("*", "auth", null),
  row("GET", "(?:health|openapi\\.json|docs|redoc)", null),
  row("*", "users", "kullanici:yonet"),
  // Profile and the agent connect info are for any logged-in user; only tokens need token:kendi.
  row("*", "me/tokens", "token:kendi"),
  row("*", "me", "veri:oku"),
  // Work data, not configuration: cost reads and the alert-event list (rules stay ayar:yaz).
  row("GET", "pricing/cost", "veri:oku"),
  { method: "GET", pattern: /^\/api\/alerts\/?$/, perm: "veri:oku" },
  row("POST", "alerts/(?:\\d+/ack|ack-all)", "kosu:baslat"),
  row("GET", "headroom/(?:status|config|audit-reads|output-savings)", "ayar:yaz"),
  row("GET", "community/config", "ayar:yaz"), // returns localPath
  row("GET", "community/dirs", "kosu:baslat"), // lists server directories
  row("*", "(?:community|plan)/config", "ayar:yaz"),
  row("POST", "community/tasks/[^/]+/review/decision", "onay:kendi"),
  row("*", `(?:${AYAR})`, "ayar:yaz"),
  row("*", "push/send", "veri:oku"),
  row("*", "push/subscribe", "veri:oku"),
  row("POST", "flows/[^/]+/gate", "onay:kendi"),
  row("POST", "run/[^/]+/questions/[^/]+/answer", "onay:kendi"),
  row("GET", "run/(?:cwds|files|binary)", "kosu:baslat"), // read server disk: Task 9 scopes by project
  row("GET", `(?:${READ})`, "veri:oku"),
  row("*", "decisions", "onay:kendi"),
  row("*", `(?:${START})`, "kosu:baslat"),
  row("*", "(?:headroom|prices)", "ayar:yaz"),
];

/** Approval rule: admin/lead (onay:ver) approve anything; others only a run they own. */
// No user at all only happens outside the auth pipeline; with no users (single-user mode) it passes.
const canApprove = (user, ownerUserId) =>
  (!user && !require("./users").hasUsers()) ||
  can(user, "onay:ver") ||
  (!!ownerUserId && ownerUserId === user?.id);

function matchRoute(method, path) {
  const m = method === "HEAD" ? "GET" : method;
  // Express routes case-insensitively, so match lowercased (all patterns are lowercase).
  const p = path.toLowerCase();
  return ROUTE_TABLE.find((r) => (r.method === "*" || r.method === m) && r.pattern.test(p));
}

function requirePermission(req, res, next) {
  const hit = matchRoute(req.method, req.baseUrl + req.path);
  if (!hit)
    return res
      .status(403)
      .json({ error: { code: "ENOROUTEPERM", message: "bu uç için izin tanımlı değil" } });
  if (hit.perm === null || can(req.user, hit.perm)) return next();
  return res
    .status(403)
    .json({ error: { code: "EFORBIDDEN", message: "bu işlem için yetkiniz yok" } });
}

/** Walk the Express router stack and return every concrete { method, path }. */
function listAppRoutes(app) {
  const out = [];
  const mountPath = (layer) => {
    if (layer.matchers || layer.regexp?.fast_slash) return "";
    const src = layer.regexp?.source || "";
    return src
      .replace("^\\/", "/")
      .replace("\\/?(?=\\/|$)", "")
      .replace(/\\\//g, "/")
      .replace(/\/$/, "");
  };
  const walk = (stack, prefix) => {
    for (const layer of stack) {
      if (layer.route) {
        for (const method of Object.keys(layer.route.methods)) {
          out.push({ method: method.toUpperCase(), path: prefix + layer.route.path });
        }
      } else if (layer.name === "router" && layer.handle?.stack) {
        walk(layer.handle.stack, prefix + mountPath(layer));
      }
    }
  };
  walk(app._router.stack, "");
  return out;
}

module.exports = {
  PERMISSIONS,
  ROLE_PERMISSIONS,
  ROUTE_TABLE,
  can,
  canApprove,
  requirePermission,
  listAppRoutes,
};
