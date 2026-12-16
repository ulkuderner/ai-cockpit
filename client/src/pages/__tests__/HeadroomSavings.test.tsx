/**
 * @file HeadroomSavings.test.tsx
 * @description Analytics savings tab: totals, per-agent and per-project rows, the proxy-down state, and the on-demand read audit.
 * @author Caglar Ulkuderner
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import i18n from "i18next";

const request = vi.fn();
vi.mock("../../lib/api", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, request: (...a: unknown[]) => request(...a) };
});

import { HeadroomSavings } from "../../components/HeadroomSavings";

const savings = {
  available: true,
  totals: { usd: 3.5, measuredUsd: 3, projectedUsd: 0.5, pct: 12.5, tokens: 9000 },
  lifetime: { usd: 9, tokens: 70000, requests: 50 },
  breakdown: { cache: 1, compression: 2, toolSearch: 0.5 },
  byAgent: [{ agent: "anthropic", label: "Claude", requests: 5, tokens: 900, pct: 10 }],
  byProject: [
    { name: "akis-1", label: "akis-1", requests: 2, tokens: 40, usd: 0.1 },
    {
      name: "ef54a67e9c9a389d1e5b3d46f1b6762af3c20fdc",
      label: "demo-app",
      requests: 1,
      tokens: 9,
      usd: 0.05,
    },
  ],
  daily: [{ date: "2026-12-09", tokens: 200, usd: 1.5, requests: 3 }],
};

beforeEach(async () => {
  request.mockReset();
  await i18n.changeLanguage("tr");
});

describe("HeadroomSavings", () => {
  it("shows totals, agents and projects", async () => {
    request.mockImplementation((p: string) =>
      Promise.resolve(
        p.startsWith("/headroom/savings") ? savings : { available: true, requests: [] }
      )
    );
    render(<HeadroomSavings />);
    expect(await screen.findByText("$3.50")).toBeTruthy();
    expect(screen.getByText("Claude")).toBeTruthy();
    expect(screen.getByText("akis-1")).toBeTruthy();
    expect(screen.getByText("demo-app").getAttribute("title")).toBe(
      "ef54a67e9c9a389d1e5b3d46f1b6762af3c20fdc"
    );
  });

  it("says the proxy is not running when /stats is unavailable", async () => {
    request.mockResolvedValue({ available: false });
    render(<HeadroomSavings />);
    expect(await screen.findByText(/Headroom vekili çalışmıyor/)).toBeTruthy();
  });

  it("runs the read audit only on request", async () => {
    request.mockImplementation((p: string) =>
      Promise.resolve(
        p === "/headroom/audit-reads"
          ? { available: true, report: { total_reads: 4 } }
          : p.startsWith("/headroom/savings")
            ? savings
            : { available: true, requests: [] }
      )
    );
    render(<HeadroomSavings />);
    await screen.findByText("$3.50");
    expect(request.mock.calls.some(([p]) => p === "/headroom/audit-reads")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: /Okuma denetimi/ }));
    await waitFor(() => expect(screen.getByText(/total_reads/)).toBeTruthy());
  });
});
