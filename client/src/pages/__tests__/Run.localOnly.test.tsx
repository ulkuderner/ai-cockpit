/**
 * @file Run.localOnly.test.tsx
 * @description The Run page turns the cloud agents off and shows a strip when the selected cwd is a repo labeled local-only (explicit label, or unlabeled with enforcement on); a failed label lookup never blocks the page.
 * @author Caglar Ulkuderner
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, act, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import i18n from "i18next";

// Mutable per-test label answer read by the cockpit mock below.
let labelAnswer: Record<string, unknown> | Error = new Error("offline");
vi.mock("../../lib/cockpit", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    modelsApi: {
      repoLabel: vi.fn(() =>
        labelAnswer instanceof Error ? Promise.reject(labelAnswer) : Promise.resolve(labelAnswer)
      ),
    },
  };
});

const HOME = { kind: "home", path: "/Users/tester", label: "Home" };

// Mutable per-test cwd suggestion payload, read by the api mock below.
let cwdItems: Array<{ kind: string; path: string; label: string }> = [];

vi.mock("../../lib/api", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const r = (value: unknown) => vi.fn().mockResolvedValue(value);
  return {
    ...actual,
    api: {
      run: {
        list: r({ runs: [], items: [] }),
        history: r({ items: [] }),
        binary: r({ found: true, path: "/usr/bin/claude" }),
        models: r({
          provider: "claude",
          dynamic: false,
          source: "observed-and-aliases",
          items: [],
        }),
        cwds: vi.fn().mockImplementation(() => Promise.resolve({ items: cwdItems })),
        files: r({ items: [] }),
        start: r({ id: "run-1", status: "running" }),
        get: r({ id: "run-1", status: "running", messages: [], envelopes: [] }),
        send: r({ messageId: "m-1" }),
        kill: r({ ok: true }),
      },
      ccConfig: {
        commands: r({ items: [] }),
        plugins: r({ plugins: [] }),
        file: r({ content: "" }),
      },
      sessions: {
        list: r({ sessions: [], total: 0, limit: 50, offset: 0 }),
        transcript: r({ messages: [] }),
      },
    },
  };
});

vi.mock("../../lib/eventBus", () => ({
  eventBus: {
    subscribe: () => () => {},
    publish: () => {},
    onConnection: () => () => {},
    connected: true,
    setConnected: () => {},
  },
}));

import { Run } from "../Run";

class ObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}
globalThis.ResizeObserver =
  globalThis.ResizeObserver || (ObserverStub as unknown as typeof ResizeObserver);
for (const fn of ["scrollIntoView", "scrollBy", "scrollTo"] as const) {
  if (!(Element.prototype as unknown as Record<string, unknown>)[fn]) {
    (Element.prototype as unknown as Record<string, unknown>)[fn] = function () {};
  }
}

async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
  });
}

async function renderRun() {
  const utils = render(
    <MemoryRouter initialEntries={["/run"]}>
      <Run />
    </MemoryRouter>
  );
  await settle();
  return utils;
}

beforeEach(() => {
  i18n.changeLanguage("en");
});

afterEach(() => {
  vi.clearAllMocks();
});

const claudeCard = () =>
  within(screen.getByRole("dialog")).getByRole("button", { name: /Run Claude Code/ });

describe("Run page - local-only repo label", () => {
  beforeEach(() => {
    cwdItems = [HOME];
  });

  it("disables the cloud agents and shows the strip for an enforced local-only cwd", async () => {
    labelAnswer = { label: "local-only", explicit: true, hint: null, enforceUnlabeled: false };
    await renderRun();
    expect(claudeCard()).toBeDisabled();
    expect(screen.getByText(i18n.t("run:localOnlyStrip"))).toBeInTheDocument();
  });

  it("keeps the agents enabled when the label lookup fails", async () => {
    labelAnswer = new Error("offline");
    await renderRun();
    expect(claudeCard()).toBeEnabled();
    expect(screen.queryByText(i18n.t("run:localOnlyStrip"))).toBeNull();
  });
});
