/**
 * @file budget.test.ts
 * @description Tests for the budget gauge helpers: limit parsing/persistence, rolling spend
 * summary over the existing daily_costs, and threshold marks.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { describe, it, expect, beforeEach } from "vitest";
import {
  BUDGET_KEY,
  parseLimit,
  readBudget,
  writeBudget,
  spendSummary,
  reachedMark,
  localDate,
} from "../budget";

describe("budget helpers", () => {
  beforeEach(() => localStorage.clear());

  it("parses limits; empty, zero, negative and junk mean off", () => {
    expect(parseLimit("12.5")).toBe(12.5);
    expect(parseLimit(" 3 ")).toBe(3);
    expect(parseLimit("")).toBeNull();
    expect(parseLimit("0")).toBeNull();
    expect(parseLimit("-4")).toBeNull();
    expect(parseLimit("abc")).toBeNull();
  });

  it("persists limits in localStorage and tolerates bad stored data", () => {
    expect(readBudget()).toEqual({ daily: null, weekly: null });
    writeBudget({ daily: 10, weekly: null });
    expect(JSON.parse(localStorage.getItem(BUDGET_KEY)!)).toEqual({ daily: 10, weekly: null });
    expect(readBudget()).toEqual({ daily: 10, weekly: null });
    localStorage.setItem(BUDGET_KEY, "{not json");
    expect(readBudget()).toEqual({ daily: null, weekly: null });
    localStorage.setItem(BUDGET_KEY, JSON.stringify({ daily: "x", weekly: -1 }));
    expect(readBudget()).toEqual({ daily: null, weekly: null });
  });

  it("sums today and the rolling 7 days, filling missing days with zero", () => {
    const today = new Date(2026, 11, 10, 15, 0, 0);
    expect(localDate(today)).toBe("2026-12-10");
    const s = spendSummary(
      [
        { date: "2026-12-01", cost: 100 }, // outside the 7-day window
        { date: "2026-12-04", cost: 1 },
        { date: "2026-12-08", cost: 2 },
        { date: "2026-12-10", cost: 4 },
      ],
      today
    );
    expect(s.today).toBe(4);
    expect(s.week).toBe(7);
    expect(s.last7.map((d) => d.date)).toEqual([
      "2026-12-04",
      "2026-12-05",
      "2026-12-06",
      "2026-12-07",
      "2026-12-08",
      "2026-12-09",
      "2026-12-10",
    ]);
    expect(s.last7.map((d) => d.cost)).toEqual([1, 0, 0, 0, 2, 0, 4]);
  });

  it("reports the highest threshold mark reached", () => {
    expect(reachedMark(4, 10)).toBeNull();
    expect(reachedMark(5, 10)).toBe(50);
    expect(reachedMark(8, 10)).toBe(75);
    expect(reachedMark(9.5, 10)).toBe(90);
    expect(reachedMark(12, 10)).toBe(100);
    expect(reachedMark(12, null)).toBeNull();
  });
});
