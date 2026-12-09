/**
 * @file AttentionBudget.test.tsx
 * @description Tests for the "waiting on you" queue card, its sidebar counter and the budget gauge.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import i18n from "i18next";

const request = vi.fn();
const totalCost = vi.fn();
vi.mock("../../lib/api", async (importOriginal) => {
  const actual = await importOriginal<{ api: Record<string, unknown> }>();
  return {
    ...actual,
    request: (...a: unknown[]) => request(...a),
    api: { ...actual.api, pricing: { totalCost: () => totalCost() } },
  };
});

import { AttentionQueue, AttentionCount } from "../AttentionQueue";
import { BudgetCard } from "../BudgetCard";
import { BUDGET_KEY, localDate } from "../../lib/budget";
import { setScope } from "../../lib/dataScope";

const queue = {
  hours: 24,
  count: 2,
  items: [
    {
      id: "ask",
      session_id: "s1",
      session_name: "Alpha",
      name: "Main",
      type: "main",
      kind: "awaiting",
      reason: "notification",
      since: new Date(Date.now() - 60000).toISOString(),
    },
    {
      id: "boom",
      session_id: "s2",
      session_name: "Beta",
      name: "Explorer",
      type: "subagent",
      kind: "error",
      reason: null,
      since: new Date(Date.now() - 120000).toISOString(),
    },
  ],
};

describe("AttentionQueue", () => {
  beforeEach(async () => {
    request.mockReset();
    setScope({ mode: "all", selected: [], provider: "both" });
    await i18n.changeLanguage("tr");
  });

  it("card and sidebar counter share one fetch", async () => {
    request.mockResolvedValue(queue);
    render(
      <MemoryRouter>
        <AttentionCount />
        <AttentionQueue />
      </MemoryRouter>
    );
    await waitFor(() => expect(screen.getByText("Seni bekliyor")).toBeTruthy());
    expect(screen.getByText("2")).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("follows the selected data scope and refetches when it changes", async () => {
    request.mockResolvedValue(queue);
    setScope({ mode: "local", selected: [], provider: "both" });
    render(<AttentionCount />);
    await waitFor(() => expect(request).toHaveBeenCalledWith("/agents/attention?sources=local"));
    setScope({ mode: "all", selected: [], provider: "claude" });
    await waitFor(() => expect(request).toHaveBeenCalledWith("/agents/attention?providers=claude"));
  });

  it("lists waiting and failed agents with links to their sessions", async () => {
    request.mockResolvedValue(queue);
    render(
      <MemoryRouter>
        <AttentionQueue />
      </MemoryRouter>
    );
    await waitFor(() => expect(screen.getByText("Seni bekliyor")).toBeTruthy());
    expect(request).toHaveBeenCalledWith("/agents/attention");
    expect(screen.getByText("2 kayıt · son 24 saatteki hatalar")).toBeTruthy();
    const ask = screen.getByText("Main").closest("a")!;
    expect(ask.getAttribute("href")).toBe("/sessions/s1");
    expect(within(ask).getByText("Alpha")).toBeTruthy();
    const boom = screen.getByText("Explorer").closest("a")!;
    expect(within(boom).getByText("Hata")).toBeTruthy();
  });

  it("renders nothing when the queue is empty", async () => {
    request.mockResolvedValue({ hours: 24, count: 0, items: [] });
    const { container } = render(
      <MemoryRouter>
        <AttentionQueue />
      </MemoryRouter>
    );
    await waitFor(() => expect(request).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });

  it("sidebar counter shows the count and hides at zero", async () => {
    request.mockResolvedValue(queue);
    const { unmount } = render(<AttentionCount />);
    await waitFor(() => expect(screen.getByText("2")).toBeTruthy());
    unmount();
    request.mockResolvedValue({ hours: 24, count: 0, items: [] });
    const { container } = render(<AttentionCount />);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    expect(container.textContent).toBe("");
  });
});

describe("BudgetCard", () => {
  beforeEach(async () => {
    totalCost.mockReset();
    localStorage.clear();
    await i18n.changeLanguage("tr");
  });

  it("renders nothing when no limit is set", () => {
    const { container } = render(<BudgetCard />);
    expect(container.textContent).toBe("");
    expect(totalCost).not.toHaveBeenCalled();
  });

  it("shows spend against limits with marks and a 7-day sparkline", async () => {
    localStorage.setItem(BUDGET_KEY, JSON.stringify({ daily: 10, weekly: 50 }));
    totalCost.mockResolvedValue({
      total_cost: 30,
      daily_costs: [{ date: localDate(new Date()), cost: 8 }],
    });
    render(<BudgetCard />);
    await waitFor(() => expect(screen.getByText("Bütçe")).toBeTruthy());
    const daily = screen.getByRole("meter", { name: "Günlük" });
    expect(daily.getAttribute("aria-valuenow")).toBe("8");
    expect(daily.getAttribute("aria-valuemax")).toBe("10");
    expect(screen.getAllByTestId("budget-mark")).toHaveLength(8);
    expect(screen.getByText("%75")).toBeTruthy();
    expect(screen.getByTestId("budget-sparkline").querySelectorAll("rect")).toHaveLength(7);
  });
});
