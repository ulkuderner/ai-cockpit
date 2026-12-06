/**
 * @file Suggestions.test.tsx
 * @description Suggestions page: cards and history list, "Seen" dismisses with id and signature and removes the card, empty state.
 * @author Caglar Ulkuderner
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, act, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import i18n from "i18next";

const api = vi.hoisted(() => ({ list: vi.fn(), dismiss: vi.fn() }));
vi.mock("../../lib/cockpit", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  suggestionsApi: api,
}));

import Suggestions from "../Suggestions";

const card = (n: number) => ({
  id: `stale-task:${n}`,
  rule: "stale-task",
  subject: String(n),
  audience: ["owner"],
  titleKey: "suggestions.staleTask",
  params: { task: `#${n}`, owner: "ayse", lastActivityAt: null },
  signature: `sig${n}`,
});

async function renderPage() {
  render(
    <MemoryRouter>
      <Suggestions />
    </MemoryRouter>
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

beforeEach(() => {
  i18n.changeLanguage("tr");
  vi.clearAllMocks();
});

describe("Suggestions page", () => {
  it("lists cards and history, and Seen dismisses with id and signature", async () => {
    api.list.mockResolvedValue({
      items: [card(1), card(2)],
      history: [{ id: "fix-rounds:12", signature: "s", dismissed_at: "2026-12-04T10:00:00Z" }],
    });
    api.dismiss.mockResolvedValue({ ok: true });
    await renderPage();
    expect(screen.getByText(/#1 uzun süredir/)).toBeInTheDocument();
    expect(screen.getByText(/#2 uzun süredir/)).toBeInTheDocument();
    expect(screen.getByText("Geçmiş (1)")).toBeInTheDocument();
    expect(screen.getByText("fix-rounds:12")).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: /Gördüm/ })[0]!);
    expect(api.dismiss).toHaveBeenCalledWith("stale-task:1", "sig1");
    await waitFor(() => expect(screen.queryByText(/#1 uzun süredir/)).toBeNull());
    expect(screen.getByText(/#2 uzun süredir/)).toBeInTheDocument();
  });

  it("shows the empty state", async () => {
    api.list.mockResolvedValue({ items: [], history: [] });
    await renderPage();
    expect(screen.getByText("Şu an öneri yok.")).toBeInTheDocument();
  });

  it("shows an error and no empty state when loading fails", async () => {
    api.list.mockRejectedValue(new Error("boom"));
    await renderPage();
    expect(screen.getByRole("alert")).toHaveTextContent("boom");
    expect(screen.queryByText("Şu an öneri yok.")).toBeNull();
  });
});
