/**
 * @file CommunityCost.test.tsx
 * @description Task cost on the Community page: the badge shows the USD price and an unpriced warning, a dash for unknown cost, and the "Görevi tamamla" dialog shows the preview (boxes to tick) and POSTs only after the confirm button.
 * @author Caglar Ulkuderner
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, act, screen, within, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import i18n from "i18next";

vi.mock("../../lib/cockpit", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    cockpit: {
      communityConfig: vi.fn(() =>
        Promise.resolve({ provider: "github", localPath: "/x", repo: "a/b", label: "l" })
      ),
      communityBoard: vi.fn(() =>
        Promise.resolve({
          provider: "github",
          review_name: "PR",
          me: "tester",
          tasks: [],
          done: [{ number: 5, title: "Bitti", url: null, at: "2026-11-04T06:00:00Z", by: [] }],
          progress: { done: 1, total: 1, ratio: 1 },
          totals: {
            open: 0,
            mine: 0,
            taken: 0,
            review: 0,
            ready: 0,
            open_estimate_ms: 0,
            open_unestimated: 0,
          },
        })
      ),
      communityMembers: vi.fn(() => Promise.resolve({ provider: "github", members: [] })),
      flows: vi.fn(() => Promise.resolve({ runs: [] })),
      completePreview: vi.fn(() =>
        Promise.resolve({
          id: "T7",
          plan_file: "docs/plan.md",
          boxes: 3,
          ledger: { already: false },
          commit: { command: ["git", "commit", "-m", "chore: tamamla"] },
        })
      ),
      completeTask: vi.fn(() => Promise.resolve({ ticked: 3, ledger: true, committed: true })),
    },
  };
});

import Community, { TaskCostBadge } from "../Community";
import { cockpit } from "../../lib/cockpit";

beforeEach(() => {
  i18n.changeLanguage("tr");
});
afterEach(() => {
  vi.clearAllMocks();
});

describe("task cost", () => {
  it("shows the price and a warning for unpriced models", () => {
    render(
      <TaskCostBadge
        cost={{ cost_usd: 1.234, sessions: 2, duration_ms: 5_400_000, unpriced: true }}
      />
    );
    expect(screen.getByText("$1.23")).toBeInTheDocument();
    expect(
      screen.getByLabelText(i18n.t("community.cost.unpriced", { ns: "cockpit" }))
    ).toBeInTheDocument();
    expect(screen.getByText(/1 sa 30 dk/)).toBeInTheDocument();
  });

  it("shows a dash for unknown cost", () => {
    render(
      <TaskCostBadge cost={{ cost_usd: null, sessions: 0, duration_ms: 0, unpriced: false }} />
    );
    expect(screen.getByText("-")).toBeInTheDocument();
    render(<TaskCostBadge />);
    expect(screen.getAllByText("-")).toHaveLength(2);
  });

  it("complete dialog shows the preview and posts only after confirm", async () => {
    render(
      <MemoryRouter>
        <Community />
      </MemoryRouter>
    );
    const open = await screen.findByRole("button", { name: "Görevi tamamla" });
    await act(async () => {
      fireEvent.click(open);
    });
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText(/işaretlenecek kutu: 3/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Push yapılmaz/)).toBeInTheDocument();
    expect(cockpit.completeTask).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Onayla" }));
    });
    await waitFor(() => expect(cockpit.completeTask).toHaveBeenCalledWith(5));
  });
});
