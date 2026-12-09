/**
 * @file budget.ts
 * @description Budget gauge helpers: daily/weekly USD limits kept in localStorage (like the
 * notification preferences), and spend derived from the existing `/api/pricing/cost` daily_costs.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

/** Daily and weekly USD limits; null means that limit is off. */
export interface BudgetLimits {
  daily: number | null;
  weekly: number | null;
}

export const BUDGET_KEY = "ai-cockpit.budget";
export const BUDGET_MARKS = [50, 75, 90, 100] as const;

/** Parse a limit typed by the user. Empty, zero, negative or non-numeric input means off. */
export function parseLimit(raw: unknown): number | null {
  const n = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
  return typeof n === "number" && n > 0 && Number.isFinite(n) ? n : null;
}

export function readBudget(): BudgetLimits {
  try {
    const v = JSON.parse(localStorage.getItem(BUDGET_KEY) || "{}");
    return { daily: parseLimit(v?.daily), weekly: parseLimit(v?.weekly) };
  } catch {
    return { daily: null, weekly: null };
  }
}

export function writeBudget(limits: BudgetLimits): void {
  localStorage.setItem(BUDGET_KEY, JSON.stringify(limits));
}

/** YYYY-MM-DD in local time, matching the server's tz_offset day buckets. */
export function localDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Today's spend, the rolling 7-day total and the per-day series (oldest first). */
export function spendSummary(daily: { date: string; cost: number }[], today: Date) {
  const byDate = new Map(daily.map((d) => [d.date, d.cost]));
  const last7 = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6 + i);
    const date = localDate(d);
    return { date, cost: byDate.get(date) ?? 0 };
  });
  const week = last7.reduce((s, d) => s + d.cost, 0);
  return { today: last7[6]?.cost ?? 0, week, last7 };
}

/** Highest threshold mark (50/75/90/100) the spend has reached, or null. */
export function reachedMark(spent: number, limit: number | null): number | null {
  if (!limit) return null;
  const pct = (spent / limit) * 100;
  return [...BUDGET_MARKS].reverse().find((m) => pct >= m) ?? null;
}
