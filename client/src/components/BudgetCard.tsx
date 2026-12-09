/**
 * @file BudgetCard.tsx
 * @description Budget gauge for the Dashboard (spend vs daily/weekly USD limit with 50/75/90/100%
 * marks and a 7-day spend sparkline) and its Settings form. Spend comes from the existing
 * `/api/pricing/cost` daily_costs; limits live in localStorage (empty = off).
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Wallet } from "lucide-react";
import { api } from "../lib/api";
import { fmtCost } from "../lib/format";
import {
  BUDGET_MARKS,
  parseLimit,
  reachedMark,
  readBudget,
  spendSummary,
  writeBudget,
} from "../lib/budget";

type Summary = ReturnType<typeof spendSummary>;

function Gauge({ label, spent, limit }: { label: string; spent: number; limit: number }) {
  const { i18n } = useTranslation("cockpit");
  const pct = Math.min(100, (spent / limit) * 100);
  const mark = reachedMark(spent, limit);
  const color =
    mark === 100
      ? "bg-red-500"
      : mark === 90
        ? "bg-orange-500"
        : mark === 75
          ? "bg-amber-400"
          : "bg-emerald-500";
  return (
    <div>
      <div className="flex items-baseline gap-2 text-xs mb-1">
        <span className="font-medium text-gray-300">{label}</span>
        <span className="text-gray-400 tabular-nums">
          {fmtCost(spent)} / {fmtCost(limit)}
        </span>
        {mark !== null && (
          <span
            className={`ml-auto rounded px-1.5 font-semibold ${
              mark === 100 ? "bg-red-500/15 text-red-300" : "bg-amber-500/15 text-amber-300"
            }`}
          >
            {new Intl.NumberFormat(i18n.language, { style: "percent" }).format(mark / 100)}
          </span>
        )}
      </div>
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={limit}
        aria-valuenow={Math.round(spent * 100) / 100}
        className="relative h-2.5 rounded-full bg-surface-3"
      >
        <div className={`h-full rounded-full ${color}`} style={{ width: `${pct}%` }} />
        {BUDGET_MARKS.map((m) => (
          <span
            key={m}
            data-testid="budget-mark"
            title={`${m}%`}
            className="absolute -top-0.5 -bottom-0.5 w-px bg-gray-400/70"
            style={{ left: `calc(${m}% - ${m === 100 ? 1 : 0}px)` }}
          />
        ))}
      </div>
    </div>
  );
}

function Sparkline({ days }: { days: Summary["last7"] }) {
  const max = Math.max(...days.map((d) => d.cost), 0.0001);
  const w = 14;
  const gap = 4;
  const h = 32;
  return (
    <svg
      data-testid="budget-sparkline"
      width={days.length * (w + gap) - gap}
      height={h}
      role="img"
      aria-label={days.map((d) => `${d.date} ${fmtCost(d.cost)}`).join(", ")}
    >
      {days.map((d, i) => {
        const bh = Math.max(1, (d.cost / max) * h);
        return (
          <rect
            key={d.date}
            x={i * (w + gap)}
            y={h - bh}
            width={w}
            height={bh}
            rx={2}
            className={i === days.length - 1 ? "fill-accent" : "fill-gray-500/60"}
          >
            <title>{`${d.date}: ${fmtCost(d.cost)}`}</title>
          </rect>
        );
      })}
    </svg>
  );
}

/** Dashboard card; renders nothing while both limits are off. */
export function BudgetCard() {
  const { t } = useTranslation("cockpit");
  const [limits] = useState(readBudget);
  const [summary, setSummary] = useState<Summary | null>(null);
  const enabled = limits.daily !== null || limits.weekly !== null;
  useEffect(() => {
    if (!enabled) return;
    const load = () =>
      api.pricing
        .totalCost()
        .then((r) => setSummary(spendSummary(r.daily_costs ?? [], new Date())))
        .catch(() => {});
    load();
    const poll = setInterval(load, 60000);
    return () => clearInterval(poll);
  }, [enabled]);
  if (!enabled || !summary) return null;
  return (
    <section className="card p-5" aria-labelledby="budget-title">
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <Wallet className="w-4 h-4 text-emerald-400" aria-hidden />
        <h2 id="budget-title" className="text-sm font-semibold text-gray-200">
          {t("budget.title")}
        </h2>
        <span className="ml-auto text-xs text-gray-500">{t("budget.hint")}</span>
      </div>
      <div className="flex flex-wrap items-end gap-6">
        <div className="flex-1 min-w-[14rem] space-y-3">
          {limits.daily !== null && (
            <Gauge label={t("budget.daily")} spent={summary.today} limit={limits.daily} />
          )}
          {limits.weekly !== null && (
            <Gauge label={t("budget.weekly")} spent={summary.week} limit={limits.weekly} />
          )}
        </div>
        <div className="text-[11px] text-gray-500">
          <div className="mb-1">{t("budget.last7")}</div>
          <Sparkline days={summary.last7} />
        </div>
      </div>
    </section>
  );
}

/** Settings form: two USD inputs, saved as you type; empty turns a limit off. */
export function BudgetSettings() {
  const { t } = useTranslation("cockpit");
  const [values, setValues] = useState(() => {
    const b = readBudget();
    return { daily: b.daily?.toString() ?? "", weekly: b.weekly?.toString() ?? "" };
  });
  const update = (key: "daily" | "weekly", raw: string) => {
    const next = { ...values, [key]: raw };
    setValues(next);
    writeBudget({ daily: parseLimit(next.daily), weekly: parseLimit(next.weekly) });
  };
  return (
    <div className="card p-4">
      <p className="text-xs text-gray-500 mb-3">{t("budget.settingsHint")}</p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {(["daily", "weekly"] as const).map((key) => (
          <label key={key} className="text-xs text-gray-400">
            <span className="block mb-1">{t(`budget.${key}Limit`)}</span>
            <input
              type="number"
              min={0}
              step="0.01"
              inputMode="decimal"
              placeholder={t("budget.off")}
              value={values[key]}
              onChange={(e) => update(key, e.target.value)}
              className="w-full rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm text-gray-200"
            />
          </label>
        ))}
      </div>
    </div>
  );
}
