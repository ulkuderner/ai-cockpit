/**
 * @file Run.routing.test.tsx
 * @description Run page routing support: the "Automatic (routing)" model option with its no-local-model warning, ?cwd=&model=auto prefill, no resume id on an auto start, and the view switching to the successor run (with a one-line note) on a run_handoff message.
 * @author Caglar Ulkuderner
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, act, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import i18n from "i18next";

const bus = vi.hoisted(() => ({ cb: null as null | ((m: unknown) => void) }));
let modelItems: Array<Record<string, unknown>> = [];
const run = (id: string, model: string) => ({
  id,
  status: "running",
  provider: "claude",
  mode: "conversation",
  model,
  cwd: "/tmp/demo-repo",
  startedAt: 1,
  messages: [],
  envelopes: [],
});

vi.mock("../../lib/cockpit", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    modelsApi: { repoLabel: vi.fn(() => Promise.reject(new Error("offline"))) },
  };
});

const startSpy = vi.hoisted(() => vi.fn());
vi.mock("../../lib/api", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const r = (value: unknown) => vi.fn().mockResolvedValue(value);
  return {
    ...actual,
    api: {
      run: {
        list: r({ runs: [], items: [], activeCount: 0, maxConcurrent: 5 }),
        history: r({ items: [] }),
        binary: r({ found: true, path: "/usr/bin/claude", provider: "claude" }),
        models: vi.fn(() =>
          Promise.resolve({
            provider: "claude",
            dynamic: false,
            source: "claude-cli-curated-aliases",
            items: modelItems,
          })
        ),
        cwds: r({ items: [{ kind: "home", path: "/Users/tester", label: "Home" }] }),
        files: r({ items: [] }),
        start: startSpy,
        get: vi.fn(() => Promise.resolve(run("run-2", "claude:sonnet"))),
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
    subscribe: (cb: (m: unknown) => void) => {
      bus.cb = cb;
      return () => {};
    },
    publish: () => {},
    onConnection: () => () => {},
    connected: true,
    setConnected: () => {},
  },
}));

import { Run } from "../Run";

globalThis.ResizeObserver =
  globalThis.ResizeObserver ||
  (class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver);
for (const fn of ["scrollIntoView", "scrollBy", "scrollTo"] as const) {
  if (!(Element.prototype as unknown as Record<string, unknown>)[fn]) {
    (Element.prototype as unknown as Record<string, unknown>)[fn] = function () {};
  }
}

async function renderRun(url: string) {
  render(
    <MemoryRouter initialEntries={[url]}>
      <Run />
    </MemoryRouter>
  );
  for (let i = 0; i < 4; i++)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
}

beforeEach(() => {
  i18n.changeLanguage("en");
  modelItems = [{ id: "auto" }, { id: "sonnet", label: "Sonnet" }];
  startSpy.mockResolvedValue(run("run-1", "auto"));
});
afterEach(() => vi.clearAllMocks());

describe("Run page routing", () => {
  it("offers the Automatic option, prefilled by ?model=auto, with a warning when no local model is listed", async () => {
    await renderRun("/run?cwd=%2Ftmp%2Fdemo-repo&model=auto");
    expect(screen.getAllByText("Automatic (routing)").length).toBeGreaterThan(0);
    expect(screen.getByText(i18n.t("run:fields.autoNoLocal"))).toBeInTheDocument();
  });

  it("shows no warning when an ollama model is listed", async () => {
    modelItems = [{ id: "auto" }, { id: "ollama:qwen3", label: "qwen3" }];
    await renderRun("/run?model=auto");
    expect(screen.queryByText(i18n.t("run:fields.autoNoLocal"))).toBeNull();
  });

  it("keeps the Custom input for an unknown model when the list is empty", async () => {
    modelItems = [];
    await renderRun("/run?model=auto");
    expect(
      screen.getByPlaceholderText(i18n.t("run:fields.modelCustomPlaceholder"))
    ).toBeInTheDocument();
    expect(screen.queryByText(i18n.t("run:fields.autoNoLocal"))).toBeNull();
  });

  it("still shows the handoff line when fetching the successor fails", async () => {
    const { api } = await import("../../lib/api");
    vi.mocked(api.run.get).mockRejectedValueOnce(new Error("gone"));
    await renderRun("/run?model=auto&prompt=fix&autostart=1&cwd=%2Ftmp%2Fdemo-repo");
    await act(async () => {
      bus.cb?.({
        type: "run_handoff",
        data: {
          rootRunId: "run-1",
          fromRunId: "run-1",
          toRunId: "run-2",
          link: "ollama:qwen3",
          reason: "repeat",
        },
      });
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(
      await screen.findByText("ollama:qwen3 entered a loop (repeat), continuing with run-2")
    ).toBeInTheDocument();
  });

  it("switches to the successor run and shows the handoff line on run_handoff", async () => {
    await renderRun("/run?model=auto&prompt=fix&autostart=1&cwd=%2Ftmp%2Fdemo-repo");
    expect(startSpy).toHaveBeenCalledTimes(1);
    expect(startSpy.mock.calls[0]?.[0]).toMatchObject({
      model: "auto",
      resumeSessionId: undefined,
    });
    await act(async () => {
      bus.cb?.({
        type: "run_handoff",
        data: {
          rootRunId: "run-1",
          fromRunId: "run-1",
          toRunId: "run-2",
          link: "ollama:qwen3",
          reason: "repeat",
        },
      });
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(
      await screen.findByText("ollama:qwen3 entered a loop (repeat), continuing with claude:sonnet")
    ).toBeInTheDocument();
  });

  it("follows handedOffTo when the attached run is killed", async () => {
    const { api } = await import("../../lib/api");
    vi.mocked(api.run.list).mockResolvedValue({
      runs: [],
      items: [{ id: "run-1", sessionId: "s1", status: "running" }],
      activeCount: 1,
      maxConcurrent: 5,
    } as never);
    vi.mocked(api.run.get).mockResolvedValueOnce({
      ...run("run-1", "ollama:qwen3"),
      status: "killed",
      handedOffTo: "run-2",
    } as never);
    await renderRun("/run?session=s1");
    expect(vi.mocked(api.run.get).mock.calls.map((c) => c[0])).toEqual(["run-1", "run-2"]);
  });
});
