/**
 * @file Models.test.tsx
 * @description Models screen: the pool switch is disabled with its reason for subscription accounts, the config preview shows only the "$ENV" reference and never a key value, and the ccr install command is shown first and only runs after the explicit confirm button.
 * @author Caglar Ulkuderner
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, act, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import i18n from "i18next";

let accounts: Array<Record<string, unknown>> = [];
let configPreview: Record<string, unknown> = {};
let routingAnswer: Promise<unknown> | null = null;
const setRoutingSpy = vi.hoisted(() => vi.fn((c: unknown) => Promise.resolve(c)));
const installSpy = vi.hoisted(() => vi.fn(() => Promise.resolve({ ok: true, output: "" })));

vi.mock("../../lib/cockpit", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    modelsApi: {
      accounts: vi.fn(() => Promise.resolve(accounts)),
      localModels: vi.fn(() =>
        Promise.resolve({
          ollama: { running: false, models: [] },
          lmstudio: { running: false, models: [] },
        })
      ),
      ccrStatus: vi.fn(() =>
        Promise.resolve({
          installed: false,
          version: null,
          gateway: { host: "127.0.0.1", port: 3456, up: false },
          hasSqlite: false,
        })
      ),
      ccrInstallPreview: vi.fn(() =>
        Promise.resolve({
          command: ["npm", "install", "-g", "@musistudio/claude-code-router"],
          installed: false,
          version: null,
        })
      ),
      ccrInstall: installSpy,
      ccrConfigPreview: vi.fn(() => Promise.resolve(configPreview)),
      ccrLogs: vi.fn(() => Promise.resolve({ items: [], note: "no-log-file" })),
      repoLabel: vi.fn(),
      routing: vi.fn(() => routingAnswer ?? Promise.reject(new Error("403"))),
      setRouting: setRoutingSpy,
      runModels: vi.fn(() => Promise.resolve({ items: [{ id: "auto" }, { id: "ollama:qwen3" }] })),
      routingOutcomes: vi.fn(() =>
        Promise.resolve({
          items: [
            {
              link: "ollama:qwen3",
              runs: 42,
              completed_rate: 0.61,
              loop_rate: 0.24,
              avg_ms: 180000,
            },
          ],
        })
      ),
    },
  };
});

import Models from "../Models";

const account = (o: Record<string, unknown> = {}) => ({
  id: "acc:1",
  provider: "OpenRouter",
  account: "ekip",
  type: "api_key",
  limit_source: "manual",
  pool: false,
  scope: null,
  ...o,
});

async function renderModels() {
  render(
    <MemoryRouter>
      <Models />
    </MemoryRouter>
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
  });
}

beforeEach(() => {
  i18n.changeLanguage("tr");
  accounts = [];
  routingAnswer = null;
  configPreview = { redacted: { Providers: [] }, skipped: [], warnings: [], writable: true };
});
afterEach(() => vi.clearAllMocks());

describe("Models screen", () => {
  it("disables the pool toggle for subscription accounts with the reason", async () => {
    accounts = [
      account({ id: "sub:claude", type: "subscription", scope: "this-machine-own-tool" }),
    ];
    await renderModels();
    const toggle = await screen.findByRole("switch", { name: /Havuz/ });
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveAttribute("title", expect.stringMatching(/havuza eklenemez/));
    expect(screen.getByText(/Yalnız bu makinede, yalnız kendi aracında/)).toBeInTheDocument();
  });

  it("shows the env reference in the config preview and never a key value", async () => {
    configPreview = {
      redacted: { Providers: [{ name: "x", api_key: "$OPENROUTER_API_KEY" }] },
      skipped: [],
      warnings: [],
      writable: true,
    };
    await renderModels();
    await screen.findByText(/\$OPENROUTER_API_KEY/);
    expect(document.body.innerHTML).not.toContain("sk-test");
  });

  it("requires explicit approval before install", async () => {
    await renderModels();
    fireEvent.click(await screen.findByRole("button", { name: /Kurulum komutunu göster/ }));
    expect(
      await screen.findByText(/npm install -g @musistudio\/claude-code-router/)
    ).toBeInTheDocument();
    expect(installSpy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Onayla ve kur/ }));
    expect(installSpy).toHaveBeenCalledTimes(1);
  });

  const routingConfig = {
    local_model: null,
    default_chain: ["ollama:@local", "ollama:@local", "claude:sonnet"],
    rules: [],
    loop: {
      repeat_window: 10,
      repeat_count: 3,
      error_repeat: 3,
      idle_minutes: 15,
      idle_tokens: 200000,
    },
    max_handoffs: 3,
  };

  it("routing section renders default chain, local warning and outcomes with a Tamamlama column", async () => {
    routingAnswer = Promise.resolve({
      config: routingConfig,
      local: { local_model: null, available: false },
    });
    await renderModels();
    expect(
      await screen.findByDisplayValue("ollama:@local > ollama:@local > claude:sonnet")
    ).toBeInTheDocument();
    expect(screen.getByText(/Yerel model tanımlı değil ya da çekili değil/)).toBeInTheDocument();
    expect(screen.getByText("Tamamlama")).toBeInTheDocument();
    expect(screen.getByText("61%")).toBeInTheDocument();
    expect(screen.queryByText("Başarı")).toBeNull();
  });

  it("adding a rule PUTs the full config", async () => {
    routingAnswer = Promise.resolve({
      config: routingConfig,
      local: { local_model: "qwen3", available: true },
    });
    await renderModels();
    fireEvent.click(await screen.findByRole("button", { name: "+ kural" }));
    fireEvent.click(screen.getByRole("button", { name: "Kaydet" }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(setRoutingSpy).toHaveBeenCalledTimes(1);
    const body = setRoutingSpy.mock.calls[0]?.[0] as {
      rules: Array<{ chain: string[] }>;
      max_handoffs: number;
    };
    expect(body.rules).toHaveLength(1);
    expect(body.rules[0]?.chain).toEqual(["ollama:@local", "ollama:@local", "claude:sonnet"]);
    expect(body.max_handoffs).toBe(3);
  });

  it("hides the routing section when the config is not readable (non-admin)", async () => {
    await renderModels();
    expect(screen.queryByText(i18n.t("cockpit:models.routing.title"))).toBeNull();
  });
});
