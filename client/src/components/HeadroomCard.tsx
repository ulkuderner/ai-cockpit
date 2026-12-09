/**
 * @file HeadroomCard.tsx
 * @description Settings card for the Headroom token-compression proxy: who runs it (cockpit, Headroom.app, nobody), start/stop with consent before the launchd agent is first written, and the routing switches.
 * @author Caglar Ulkuderner
 */

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Gauge } from "lucide-react";
import { request } from "../lib/api";

export interface HeadroomConfig {
  enabled: boolean;
  autoStart: boolean;
  globalRouting: boolean;
  learnAfterFlow: boolean;
  learnModel: string | null;
  python: string | null;
}

export interface HeadroomStatus {
  engine: { path: string; version: string | null; present: boolean };
  port6767: "free" | "cockpit" | "headroom-app" | "other";
  healthy: boolean;
  legacy8787: boolean;
  globalRouting: "off" | "on" | "foreign";
  routingPlan?: {
    writes: { file: string; change: string }[];
    conflict: { file: string; current?: string } | null;
  };
  routingEvent?: { type: string; at: string } | null;
  installed: boolean;
  agentFile: string;
  config: HeadroomConfig;
}

type Badge = "cockpit" | "app" | "other" | "off" | "noEngine";

function badgeOf(s: HeadroomStatus): Badge {
  if (s.port6767 === "cockpit") return "cockpit";
  if (s.port6767 === "headroom-app") return "app";
  if (s.port6767 === "other") return "other";
  if (!s.engine.present) return "noEngine";
  return "off";
}

const BADGE_CLASS: Record<Badge, string> = {
  cockpit: "bg-emerald-500/15 text-emerald-300",
  app: "bg-sky-500/15 text-sky-300",
  other: "bg-amber-500/15 text-amber-300",
  off: "bg-gray-500/15 text-gray-300",
  noEngine: "bg-red-500/15 text-red-300",
};

export function HeadroomCard() {
  const { t } = useTranslation("cockpit");
  const [status, setStatus] = useState<HeadroomStatus | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [askingRouting, setAskingRouting] = useState(false);

  const load = useCallback(
    () =>
      request<HeadroomStatus>("/headroom/status")
        .then(setStatus)
        .catch((x) => setErr((x as Error).message)),
    []
  );
  useEffect(() => {
    load();
  }, [load]);

  const act = async (path: string, body?: object) => {
    setBusy(true);
    setErr(null);
    try {
      await request(path, { method: "POST", ...(body ? { body: JSON.stringify(body) } : {}) });
      setAsking(false);
      await load();
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const setCfg = async (patch: Partial<HeadroomConfig>) => {
    setErr(null);
    try {
      await request("/headroom/config", { method: "PATCH", body: JSON.stringify(patch) });
      await load();
    } catch (x) {
      setErr((x as Error).message);
    }
  };

  if (!status) return null;
  const badge = badgeOf(status);
  const toggles: Array<keyof HeadroomConfig> = ["enabled", "autoStart", "learnAfterFlow"];
  const plan = status.routingPlan;
  const routingSection = (
    <div className="space-y-2 border-t border-border pt-3">
      <p className="text-xs font-medium text-gray-300">{t("headroom.routing.title")}</p>
      {status.globalRouting === "foreign" && plan?.conflict && (
        <p className="text-xs text-amber-300">
          {t("headroom.routing.conflict", {
            file: plan.conflict.file,
            current: plan.conflict.current ?? "",
          })}
        </p>
      )}
      {status.globalRouting === "on" && (
        <p className="text-xs text-gray-400">
          {t(status.config.globalRouting ? "headroom.routing.onOurs" : "headroom.routing.onOther")}
        </p>
      )}
      {status.globalRouting === "on" && status.config.globalRouting && (
        <button
          type="button"
          disabled={busy}
          onClick={() => act("/headroom/routing", { on: false })}
          className="rounded-lg border border-border px-3 py-1.5 text-xs text-gray-200 hover:bg-white/5 disabled:opacity-40"
        >
          {t("headroom.routing.disable")}
        </button>
      )}
      {status.globalRouting === "off" &&
        status.healthy &&
        (status.port6767 === "cockpit" || status.port6767 === "headroom-app") &&
        !askingRouting && (
          <button
            type="button"
            disabled={busy}
            onClick={() => setAskingRouting(true)}
            className="rounded-lg border border-border px-3 py-1.5 text-xs text-gray-200 hover:bg-white/5 disabled:opacity-40"
          >
            {t("headroom.routing.enable")}
          </button>
        )}
      {status.globalRouting === "off" && askingRouting && (
        <div className="space-y-2 rounded-lg bg-surface-2 p-3">
          <p className="text-xs text-gray-400">{t("headroom.routing.willWrite")}</p>
          <ul className="text-xs font-mono text-gray-300">
            {(plan?.writes ?? []).map((w) => (
              <li key={w.file}>{w.file}</li>
            ))}
          </ul>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              act("/headroom/routing", { on: true, confirm: true }).then(() =>
                setAskingRouting(false)
              )
            }
            className="rounded-lg bg-accent hover:bg-accent-hover px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
          >
            {t("headroom.routing.confirm")}
          </button>
        </div>
      )}
      {status.routingEvent?.type === "headroom_routing_reverted" && (
        <p className="text-xs text-amber-300">
          {t("headroom.routing.reverted", { at: status.routingEvent.at })}
        </p>
      )}
    </div>
  );

  return (
    <section className="card p-5 space-y-4" aria-labelledby="headroom-title">
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex-1 min-w-[240px]">
          <h3
            id="headroom-title"
            className="flex items-center gap-2 text-sm font-semibold text-gray-200"
          >
            <Gauge className="w-4 h-4 text-accent" aria-hidden />
            {t("headroom.title")}
            <span
              className={`ml-2 rounded-full px-2 py-0.5 text-[11px] font-medium ${BADGE_CLASS[badge]}`}
            >
              {t(`headroom.badge.${badge}`)}
            </span>
          </h3>
          <p className="mt-1 text-xs text-gray-500">{t("headroom.hint")}</p>
          <p className="mt-2 text-xs text-gray-400 font-mono break-all">
            {status.engine.present
              ? t("headroom.engine", {
                  version: status.engine.version ?? "?",
                  path: status.engine.path,
                })
              : t("headroom.engineMissing", { path: status.engine.path })}
          </p>
        </div>
        {badge === "off" && (
          <button
            type="button"
            disabled={busy}
            onClick={() => (status.installed ? act("/headroom/start") : setAsking(true))}
            className="rounded-lg bg-accent hover:bg-accent-hover disabled:opacity-40 px-4 py-2 text-sm font-medium text-white"
          >
            {t("headroom.start")}
          </button>
        )}
        {badge === "cockpit" && (
          <button
            type="button"
            disabled={busy}
            onClick={() => act("/headroom/stop")}
            className="rounded-lg border border-border px-4 py-2 text-sm text-gray-200 hover:bg-white/5 disabled:opacity-40"
          >
            {t("headroom.stop")}
          </button>
        )}
      </div>

      {asking && (
        <div
          className="rounded-lg border border-border p-3 space-y-2"
          role="dialog"
          aria-label={t("headroom.confirmTitle")}
        >
          <p className="text-xs text-gray-300">{t("headroom.confirmBody")}</p>
          <p className="text-xs font-mono text-gray-200 break-all">{status.agentFile}</p>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => act("/headroom/start", { confirm: true })}
              className="rounded-lg bg-accent hover:bg-accent-hover disabled:opacity-40 px-3 py-1.5 text-xs font-medium text-white"
            >
              {t("headroom.confirmStart")}
            </button>
            <button
              type="button"
              onClick={() => setAsking(false)}
              className="rounded-lg border border-border px-3 py-1.5 text-xs text-gray-300"
            >
              {t("headroom.cancel")}
            </button>
          </div>
        </div>
      )}

      {status.legacy8787 && <p className="text-xs text-amber-300">{t("headroom.legacy")}</p>}
      {badge === "other" && <p className="text-xs text-amber-300">{t("headroom.otherOwner")}</p>}
      {routingSection}

      <div className="space-y-2">
        {toggles.map((k) => (
          <label key={k} className="flex items-center gap-2 text-xs text-gray-300">
            <input
              type="checkbox"
              checked={status.config[k] === true}
              onChange={(e) => setCfg({ [k]: e.target.checked })}
            />
            {t(`headroom.cfg.${k}`)}
          </label>
        ))}
      </div>

      {err && (
        <p className="text-xs text-red-400" role="alert">
          {err}
        </p>
      )}
    </section>
  );
}
