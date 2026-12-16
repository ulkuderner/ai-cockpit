/**
 * @file AlertsNotifications.loop.test.tsx
 * @description Alert rule form offers the loop rule type with repeat/error/idle criteria checkboxes (all on by default, creating the rule with the chosen subset), and a loop alert with details.run_link shows the start-with-a-local-model link in the feed.
 * @author Caglar Ulkuderner
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, act, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import i18n from "i18next";

const createSpy = vi.hoisted(() => vi.fn(() => Promise.resolve({})));
const alertRow = {
  id: 1,
  rule_id: "r1",
  rule_name: "Loop",
  session_id: null,
  agent_id: null,
  message: "Loop: loop (repeat) Bash x",
  details: JSON.stringify({ run_link: "/run?cwd=%2Ftmp%2Fdemo-repo&model=auto" }),
  triggered_at: new Date().toISOString(),
  acknowledged_at: null,
};

vi.mock("../../lib/api", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    api: {
      alerts: {
        list: vi.fn(() => Promise.resolve({ alerts: [alertRow], items: [alertRow], total: 1 })),
        ack: vi.fn(),
        ackAll: vi.fn(),
        rules: {
          list: vi.fn(() => Promise.resolve({ rules: [], items: [] })),
          create: createSpy,
          remove: vi.fn(),
          update: vi.fn(),
        },
      },
    },
  };
});
vi.mock("../../lib/eventBus", () => ({
  eventBus: { subscribe: () => () => {}, onConnection: () => () => {}, connected: true },
}));

import { AlertsNotifications } from "../AlertsNotifications";

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
  });

beforeEach(() => {
  i18n.changeLanguage("en");
});

describe("AlertsNotifications loop rule", () => {
  it("alert rule form offers loop type and creates it with the chosen criteria", async () => {
    render(
      <MemoryRouter>
        <AlertsNotifications />
      </MemoryRouter>
    );
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /Add rule/ }));
    const select = screen.getAllByRole("combobox")[0] as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "loop" } });
    fireEvent.change(screen.getByPlaceholderText(i18n.t("alerts:rules.form.namePlaceholder")), {
      target: { value: "Loops" },
    });
    expect(screen.getAllByRole("checkbox")).toHaveLength(3);
    fireEvent.click(screen.getByRole("checkbox", { name: "Idle" }));
    fireEvent.click(screen.getByRole("button", { name: /Create rule/ }));
    await settle();
    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({ rule_type: "loop", config: { criteria: ["repeat", "error"] } })
    );
  });

  it("shows the run_link as a start-with-local-model link", async () => {
    render(
      <MemoryRouter>
        <AlertsNotifications />
      </MemoryRouter>
    );
    await settle();
    fireEvent.click(screen.getByRole("button", { name: /Activity/ }));
    await settle();
    const link = await screen.findByRole("link", {
      name: "Start with a local model in the cockpit",
    });
    expect(link).toHaveAttribute("href", "/run?cwd=%2Ftmp%2Fdemo-repo&model=auto");
  });
});
