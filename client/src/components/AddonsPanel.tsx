/**
 * @file AddonsPanel.tsx
 * @description Settings card listing the token-saving addons (installed or not) with an install that runs only after the user saw the exact commands and confirmed.
 * @author Caglar Ulkuderner
 */

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { request } from "../lib/api";

interface Addon {
  id: string;
  name: string;
  source: string;
  installed: boolean;
  commands: string[][];
}
interface AddonsState {
  addons: Addon[];
  mcpHeadroom: boolean;
  rtkHook: boolean;
}

export function AddonsPanel() {
  const { t } = useTranslation("cockpit");
  const [data, setData] = useState<AddonsState | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(
    () =>
      request<AddonsState>("/headroom/addons")
        .then(setData)
        .catch(() => setData(null)),
    []
  );
  useEffect(() => {
    load();
  }, [load]);

  const install = async (id: string) => {
    setBusy(true);
    setErr(null);
    try {
      await request(`/headroom/addons/${id}/install`, {
        method: "POST",
        body: JSON.stringify({ confirm: true }),
      });
      setAsking(null);
      await load();
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!data) return null;
  return (
    <section className="card p-5 space-y-3" aria-labelledby="addons-title">
      <h3 id="addons-title" className="text-sm font-semibold text-gray-200">
        {t("headroom.addons.title")}
      </h3>
      <p className="text-xs text-gray-500">{t("headroom.addons.hint")}</p>
      <ul className="space-y-2">
        {data.addons.map((a) => (
          <li key={a.id} className="rounded-lg bg-surface-2 p-3 space-y-2">
            <div className="flex items-center gap-3">
              <a
                href={a.source}
                target="_blank"
                rel="noreferrer"
                className="text-sm text-gray-200 hover:underline"
              >
                {a.name}
              </a>
              <span className="text-xs text-gray-500">
                {t(a.installed ? "headroom.addons.installed" : "headroom.addons.missing")}
              </span>
              {!a.installed && asking !== a.id && (
                <button
                  type="button"
                  aria-label={t("headroom.addons.installLabel", { name: a.name })}
                  onClick={() => setAsking(a.id)}
                  className="ml-auto rounded-lg border border-border px-3 py-1 text-xs text-gray-200 hover:bg-white/5"
                >
                  {t("headroom.addons.install")}
                </button>
              )}
            </div>
            {asking === a.id && (
              <div className="space-y-2">
                <p className="text-xs text-gray-400">{t("headroom.addons.willRun")}</p>
                <ul className="text-xs font-mono text-gray-300">
                  {a.commands.map((c) => (
                    <li key={c.join(" ")}>{c.join(" ")}</li>
                  ))}
                </ul>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => install(a.id)}
                  className="rounded-lg bg-accent hover:bg-accent-hover px-3 py-1 text-xs font-medium text-white disabled:opacity-40"
                >
                  {t("headroom.addons.confirm")}
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
      <p className="text-xs text-gray-400">
        {t(data.mcpHeadroom ? "headroom.addons.mcpOn" : "headroom.addons.mcpOff")} ·{" "}
        {t(data.rtkHook ? "headroom.addons.hookOn" : "headroom.addons.hookOff")}
      </p>
      {err && <p className="text-xs text-red-400">{err}</p>}
    </section>
  );
}
