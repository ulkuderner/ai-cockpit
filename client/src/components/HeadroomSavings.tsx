/**
 * @file HeadroomSavings.tsx
 * @description Analytics "Tasarruf" tab: Headroom proxy savings (totals, by agent, by project, per day), recent compressed requests, and an on-demand read audit.
 * @author Caglar Ulkuderner
 */

import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { request } from "../lib/api";

interface Savings {
  available: boolean;
  totals?: { usd: number; measuredUsd: number; projectedUsd: number; pct: number; tokens: number };
  lifetime?: { usd: number; tokens: number; requests: number };
  breakdown?: { cache: number; compression: number; toolSearch: number };
  byAgent?: { agent: string; label: string; requests: number; tokens: number; pct: number }[];
  byProject?: { name: string; label?: string; requests: number; tokens: number; usd: number }[];
  daily?: { date: string; tokens: number; usd: number; requests: number }[];
}
interface Activity {
  available: boolean;
  requests?: {
    at: string;
    model: string;
    before: number;
    after: number;
    saved: number;
    pct: number;
  }[];
}
interface Audit {
  available: boolean;
  report?: unknown;
  error?: string;
}

const usd = (n: number) => `$${n.toFixed(2)}`;

export function HeadroomSavings() {
  const { t, i18n } = useTranslation("analytics");
  const [range, setRange] = useState("30d");
  const [s, setS] = useState<Savings | null>(null);
  const [act, setAct] = useState<Activity | null>(null);
  const [audit, setAudit] = useState<Audit | null>(null);
  const [auditing, setAuditing] = useState(false);
  const n = (v: number) => v.toLocaleString(i18n.language);

  useEffect(() => {
    let live = true;
    request<Savings>(`/headroom/savings?range=${range}`)
      .then((r) => live && setS(r))
      .catch(() => live && setS({ available: false }));
    request<Activity>("/headroom/activity")
      .then((r) => live && setAct(r))
      .catch(() => live && setAct({ available: false }));
    return () => {
      live = false;
    };
  }, [range]);

  const runAudit = () => {
    setAuditing(true);
    request<Audit>("/headroom/audit-reads")
      .then(setAudit)
      .catch(() => setAudit({ available: true, error: t("headroom.auditFailed") }))
      .finally(() => setAuditing(false));
  };

  if (!s) return <p className="text-sm text-gray-500">{t("headroom.loading")}</p>;
  if (!s.available) return <p className="text-sm text-gray-400">{t("headroom.unavailable")}</p>;

  const maxDay = Math.max(1, ...(s.daily || []).map((d) => d.usd));
  return (
    <div className="space-y-6">
      <div className="flex gap-1 bg-surface-2 rounded-lg p-1 w-fit">
        {["7d", "30d", "90d"].map((r) => (
          <button
            key={r}
            onClick={() => setRange(r)}
            className={`px-3 py-1 text-xs rounded-md ${range === r ? "bg-surface-4 text-gray-200" : "text-gray-500"}`}
          >
            {t(`headroom.range.${r}`)}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <Stat label={t("headroom.sessionSaved")} value={usd(s.totals!.usd)} />
        <Stat label={t("headroom.pct")} value={`%${s.totals!.pct.toFixed(1)}`} />
        <Stat label={t("headroom.tokensSaved")} value={n(s.totals!.tokens)} />
        <Stat label={t("headroom.lifetime")} value={usd(s.lifetime!.usd)} />
      </div>

      <div className="card p-5">
        <h3 className="text-sm font-medium text-gray-300 mb-3">{t("headroom.breakdown")}</h3>
        <ul className="text-xs text-gray-400 space-y-1">
          <li>
            {t("headroom.compression")}: {usd(s.breakdown!.compression)}
          </li>
          <li>
            {t("headroom.cache")}: {usd(s.breakdown!.cache)}
          </li>
          <li>
            {t("headroom.toolSearch")}: {usd(s.breakdown!.toolSearch)}
          </li>
        </ul>
      </div>

      {!!s.daily?.length && (
        <div className="card p-5">
          <h3 className="text-sm font-medium text-gray-300 mb-3">{t("headroom.daily")}</h3>
          <div className="flex items-end gap-1 h-24" role="img" aria-label={t("headroom.daily")}>
            {s.daily.map((d) => (
              <div
                key={d.date}
                title={`${d.date}: ${usd(d.usd)}`}
                className="flex-1 bg-emerald-500/60 rounded-t"
                style={{ height: `${(d.usd / maxDay) * 100}%` }}
              />
            ))}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Table
          title={t("headroom.byAgent")}
          head={[t("headroom.agent"), t("headroom.requests"), t("headroom.tokensSaved"), "%"]}
          rows={(s.byAgent || []).map((a) => [
            a.label,
            n(a.requests),
            n(a.tokens),
            a.pct.toFixed(1),
          ])}
        />
        <Table
          title={t("headroom.byProject")}
          head={[t("headroom.project"), t("headroom.requests"), t("headroom.tokensSaved"), "$"]}
          rows={(s.byProject || []).map((p) => [
            // Raw engine key (hash or path-hash suffix) stays reachable as a tooltip.
            <span key="p" title={p.name}>
              {p.label || p.name}
            </span>,
            n(p.requests),
            n(p.tokens),
            usd(p.usd),
          ])}
        />
      </div>

      {act?.available && !!act.requests?.length && (
        <Table
          title={t("headroom.activity")}
          head={[
            t("headroom.time"),
            t("headroom.model"),
            t("headroom.before"),
            t("headroom.after"),
            "%",
          ]}
          rows={act.requests.map((r) => [
            new Date(r.at).toLocaleTimeString(i18n.language),
            r.model,
            n(r.before),
            n(r.after),
            r.pct.toFixed(1),
          ])}
        />
      )}

      <div className="card p-5">
        <button className="btn-secondary text-xs" onClick={runAudit} disabled={auditing}>
          {auditing ? t("headroom.auditing") : t("headroom.audit")}
        </button>
        {audit && (
          <pre className="mt-3 text-xs text-gray-400 whitespace-pre-wrap max-h-80 overflow-auto">
            {!audit.available
              ? t("headroom.noEngine")
              : (audit.error ?? JSON.stringify(audit.report, null, 2))}
          </pre>
        )}
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="card p-4">
      <div className="text-xs text-gray-500">{label}</div>
      <div className="text-lg text-gray-200 tabular-nums">{value}</div>
    </div>
  );
}

function Table({ title, head, rows }: { title: string; head: string[]; rows: ReactNode[][] }) {
  return (
    <div className="card p-5 overflow-x-auto">
      <h3 className="text-sm font-medium text-gray-300 mb-3">{title}</h3>
      <table className="w-full text-xs">
        <thead>
          <tr className="text-gray-500 text-left">
            {head.map((h) => (
              <th key={h} className="py-1 pr-3 font-normal">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="text-gray-300">
              {r.map((c, j) => (
                <td key={j} className="py-1 pr-3 tabular-nums">
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
