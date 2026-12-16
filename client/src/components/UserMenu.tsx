/** @file UserMenu.tsx - signed-in user, role label, logout and the "Benim işlerim / Herkes" switch. */
import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import { useAuth } from "../lib/auth";
import { unsubscribeFromPush } from "../lib/push";

export function UserMenu() {
  const { t } = useTranslation("auth");
  const { user, multiUser, mineOnly, setMineOnly } = useAuth();
  if (!multiUser || !user) return null;

  const logout = async () => {
    try {
      // Best effort: this browser must not keep receiving the signed-out user's pushes.
      // serviceWorker.ready never settles without a worker, hence the time cap.
      await Promise.race([
        unsubscribeFromPush().catch(() => {}),
        new Promise((r) => setTimeout(r, 1500)),
      ]);
      await fetch("/api/auth/logout", { method: "POST" });
    } finally {
      window.location.assign("/giris");
    }
  };
  const seg = (active: boolean) =>
    `px-2.5 py-1 text-xs ${active ? "bg-accent text-white" : "text-gray-400 hover:text-gray-200"}`;

  return (
    <div
      className="flex flex-wrap items-center justify-end gap-3 px-3 py-2 sm:px-5 lg:px-6 border-b border-border"
      aria-label={t("menu.label")}
    >
      <div
        role="group"
        aria-label={t("scope.label")}
        className="flex rounded-lg border border-border overflow-hidden"
      >
        <button
          type="button"
          aria-pressed={mineOnly}
          className={seg(mineOnly)}
          onClick={() => setMineOnly(true)}
        >
          {t("scope.mine")}
        </button>
        <button
          type="button"
          aria-pressed={!mineOnly}
          className={seg(!mineOnly)}
          onClick={() => setMineOnly(false)}
        >
          {t("scope.all")}
        </button>
      </div>
      <Link to="/profil" className="text-sm text-gray-200 hover:underline">
        {user.name || user.email}
      </Link>
      <span className="text-xs text-gray-400 rounded-full border border-border px-2 py-0.5">
        {t(`roles.${user.role}`)}
      </span>
      <button type="button" onClick={logout} className="text-xs text-gray-400 hover:text-gray-200">
        {t("menu.logout")}
      </button>
    </div>
  );
}
