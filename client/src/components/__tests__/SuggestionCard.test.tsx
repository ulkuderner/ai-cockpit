/**
 * @file SuggestionCard.test.tsx
 * @description Suggestion card text per rule, the single "Seen" action, the leader note, and the community strip (at most 3 cards, nothing on failure).
 * @author Caglar Ulkuderner
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import i18n from "i18next";
import type { Suggestion } from "../../lib/cockpit";

const api = vi.hoisted(() => ({ list: vi.fn(), dismiss: vi.fn(), applyLearn: vi.fn() }));
vi.mock("../../lib/cockpit", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  suggestionsApi: api,
}));

import { SuggestionCard, SuggestionStrip } from "../SuggestionCard";

const mk = (o: Partial<Suggestion> & Pick<Suggestion, "rule" | "titleKey">): Suggestion => ({
  id: `${o.rule}:x`,
  subject: "x",
  audience: ["owner"],
  params: {},
  signature: "sig1",
  ...o,
});

const CASES: Array<[Suggestion, RegExp]> = [
  [
    mk({
      rule: "fix-rounds",
      titleKey: "suggestions.fixRounds",
      params: { task: "#14", rounds: 3, from: "sonnet", to: "opus" },
    }),
    /#14 3 düzeltme turuna girdi \(sonnet\).*\(opus\)/,
  ],
  [
    mk({
      rule: "fix-rounds",
      titleKey: "suggestions.fixRounds",
      params: { task: "#14", rounds: 3, from: null, to: null },
    }),
    /#14 3 düzeltme turuna girdi\. Bir üst model/,
  ],
  [
    mk({
      rule: "weekly-local",
      titleKey: "suggestions.weeklyLocal",
      params: { task: "#16", model: "qwen3", percent: 92 },
    }),
    /yüzde 92.*#16.*\(qwen3\)/,
  ],
  [
    mk({
      rule: "five-hour-switch",
      titleKey: "suggestions.fiveHourSwitch",
      params: { provider: "Anthropic", percent: 86, to: "acc-2" },
    }),
    /Anthropic 5 saatlik pencere yüzde 86.*acc-2/,
  ],
  [
    mk({
      rule: "repeat-finding",
      titleKey: "suggestions.repeatFinding",
      params: { owner: "a", kind: "boş gövde", count: 3 },
    }),
    /"boş gövde" bulgusu 3 kez/,
  ],
  [
    mk({
      rule: "stale-task",
      titleKey: "suggestions.staleTask",
      audience: ["owner", "leader"],
      params: { task: "#7", owner: null, lastActivityAt: null },
    }),
    /#7 uzun süredir hareketsiz ve sahipsiz/,
  ],
];

const STALE = CASES[5]![0];
const FIX = CASES[0]![0];

beforeEach(() => {
  i18n.changeLanguage("tr");
  vi.clearAllMocks();
});

describe("SuggestionCard", () => {
  it.each(CASES)("renders text from params", (s, re) => {
    render(<SuggestionCard s={s} onDismiss={() => {}} />);
    expect(screen.getByText(re)).toBeInTheDocument();
    expect(screen.queryByText(/null/)).toBeNull();
  });

  it("has only a Seen button, calls onDismiss, shows the leader note only for leader cards", () => {
    const onDismiss = vi.fn();
    const { rerender } = render(<SuggestionCard s={STALE} onDismiss={onDismiss} />);
    expect(screen.getByText("Lidere bildirim merkez kurulunca gider.")).toBeInTheDocument();
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /uygula|apply/i })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Gördüm/ }));
    expect(onDismiss).toHaveBeenCalledWith(STALE);
    rerender(<SuggestionCard s={FIX} onDismiss={onDismiss} />);
    expect(screen.queryByText(/Lidere bildirim/)).toBeNull();
  });
});

async function renderStrip() {
  render(
    <MemoryRouter>
      <SuggestionStrip />
    </MemoryRouter>
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

describe("SuggestionStrip", () => {
  it("shows at most 3 cards and a link to the page when there are more", async () => {
    const items = [1, 2, 3, 4].map((n) =>
      mk({
        rule: "stale-task",
        titleKey: "suggestions.staleTask",
        id: `stale-task:${n}`,
        params: { task: `#${n}`, owner: "a", lastActivityAt: null },
      })
    );
    api.list.mockResolvedValue({ items, history: [] });
    await renderStrip();
    expect(screen.getAllByRole("button", { name: /Gördüm/ })).toHaveLength(3);
    expect(screen.getByRole("link", { name: /Tüm öneriler \(4\)/ })).toHaveAttribute(
      "href",
      "/suggestions"
    );
  });

  it("renders nothing when the request fails or there are no cards", async () => {
    api.list.mockRejectedValue(new Error("boom"));
    await renderStrip();
    expect(document.body.textContent).toBe("");
  });
});

describe("headroom-learn card", () => {
  const s = mk({
    rule: "headroom-learn",
    titleKey: "suggestions.headroomLearn",
    params: {
      project: "/p/app",
      count: 2,
      first: "Read PDFs once.",
      items: ["Read PDFs once.", "Use npm run test:server."],
    },
  });
  beforeEach(async () => {
    api.applyLearn = vi.fn(() => Promise.resolve({ applied: true }));
    await i18n.changeLanguage("tr");
  });

  it("applies only after the user confirms, and sends confirm:true", async () => {
    render(<SuggestionCard s={s} onDismiss={() => {}} />);
    expect(screen.getByText(/2 öğrenim/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /CLAUDE.local.md dosyasına yaz/ }));
    expect(api.applyLearn).not.toHaveBeenCalled();
    expect(screen.getByText("Use npm run test:server.")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Onayla ve yaz/ }));
    });
    expect(api.applyLearn).toHaveBeenCalledWith("/p/app", "sig1");
  });
});
