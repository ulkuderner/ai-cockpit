/**
 * @file FlowViz.test.tsx
 * @description Flow run replay scrubber, two-run comparison and the worktree panel with its guarded cleanup.
 * @author Caglar Ulkuderner
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import i18n from "i18next";

const request = vi.fn();
vi.mock("../../lib/api", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, request: (...a: unknown[]) => request(...a) };
});
const flows = vi.fn();
const flow = vi.fn();
vi.mock("../../lib/cockpit", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    cockpit: { flows: (...a: unknown[]) => flows(...a), flow: (id: string) => flow(id) },
  };
});

import { RunReplay } from "../flows/RunReplay";
import { RunCompare } from "../flows/RunCompare";
import { WorktreePanel } from "../WorktreePanel";
import type { FlowRun } from "../../lib/cockpit";

const T = (min: number) => new Date(Date.UTC(2026, 11, 1, 10, min)).toISOString();
const row = (id: number, step: string, start: number, end: number, cost = 0, status = "done") => ({
  id,
  run_id: "a",
  step,
  round: 1,
  status,
  exit_code: 0,
  session_id: null,
  log_path: null,
  note: null,
  cost_usd: cost,
  started_at: T(start),
  ended_at: T(end),
});
const runA = {
  id: "a",
  repo: "/p/app",
  cwd: "/p/app",
  task: null,
  status: "done",
  current_step: null,
  cost_usd: 3,
  cost_cap_usd: null,
  started_at: T(0),
  ended_at: T(10),
  flow: {
    ad: "ozellik",
    adimlar: [
      { id: "uygula", tur: "agent" },
      { id: "incele", tur: "agent" },
    ],
  },
  steps: [row(1, "uygula", 0, 4, 2), row(2, "incele", 4, 10, 1, "failed")],
} as unknown as FlowRun;
const runB = {
  ...runA,
  id: "b",
  cost_usd: 1.5,
  started_at: T(20),
  ended_at: T(26),
  steps: [row(3, "uygula", 20, 22, 1), row(4, "incele", 22, 26, 0.5)],
} as unknown as FlowRun;

beforeEach(async () => {
  request.mockReset();
  flows.mockReset();
  flow.mockReset();
  await i18n.changeLanguage("tr");
});

describe("RunReplay", () => {
  it("shows which steps were running or done at the scrubbed moment", () => {
    render(<RunReplay run={runA} />);
    const slider = screen.getByRole("slider", { name: "Koşuyu zamanda gez" });
    const strip = () => screen.getByRole("list", { name: "Adımlar" });
    // the scrubber starts at the end: the final outcome
    expect(within(strip()).getByText("Hata")).toBeInTheDocument();
    fireEvent.change(slider, { target: { value: String(2 * 60e3) } });
    expect(within(strip()).getByText("Çalışıyor")).toBeInTheDocument();
    expect(within(strip()).getAllByText("Bekliyor")).toHaveLength(1);
    expect(screen.getByText("+2:00 / 10:00")).toBeInTheDocument();
  });
});

describe("RunCompare", () => {
  it("lists other finished runs of the same flow and shows per-step deltas", async () => {
    flows.mockResolvedValue({
      runs: [
        { id: "a", flow: "ozellik", status: "done", started_at: T(0) },
        { id: "b", flow: "ozellik", status: "done", started_at: T(20) },
        { id: "c", flow: "baska", status: "done", started_at: T(30) },
        { id: "d", flow: "ozellik", status: "running", started_at: T(40) },
      ],
    });
    flow.mockResolvedValue({ run: runB });
    render(<RunCompare run={runA} />);
    const pick = await screen.findByRole("combobox", { name: "Karşılaştırılacak koşu" });
    expect(flows).toHaveBeenCalledWith({ repo: "/p/app" });
    expect(within(pick).getAllByRole("option")).toHaveLength(2); // placeholder + b
    fireEvent.change(pick, { target: { value: "b" } });
    const table = await screen.findByRole("table", { name: "Koşu karşılaştırması" });
    expect(flow).toHaveBeenCalledWith("b");
    const uygula = within(table).getByText("uygula").closest("tr")!;
    expect(within(uygula).getByText("-2:00")).toBeInTheDocument();
    expect(within(uygula).getByText("-$1.00")).toBeInTheDocument();
    const incele = within(table).getByText("incele").closest("tr")!;
    expect(within(incele).getByText("Hata")).toBeInTheDocument();
    expect(within(incele).getByText("Bitti")).toBeInTheDocument();
    const total = within(table).getByText("Toplam").closest("tr")!;
    expect(within(total).getByText("-4:00")).toBeInTheDocument();
    expect(within(total).getByText("-$1.50")).toBeInTheDocument();
  });
});

const wt = (o: Record<string, unknown>) => ({
  branch: "task/x",
  head: "abc",
  main: false,
  detached: false,
  locked: false,
  missing: false,
  dirty: false,
  upstream: null,
  base: "main",
  ahead: 0,
  behind: 0,
  merged: false,
  created_at: new Date(Date.now() - 3 * 86400e3).toISOString(),
  run: null,
  removable: false,
  ...o,
});
const listing = {
  repos: [
    {
      repo: "/p/app",
      main_branch: "main",
      worktrees: [
        wt({ path: "/p/app", branch: "main", main: true, base: null, ahead: null, behind: null }),
        wt({ path: "/p/app-done", branch: "task/done", merged: true, removable: true, ignored: 2 }),
        wt({
          path: "/p/app-wip",
          branch: "task/wip",
          dirty: true,
          ahead: 2,
          run: { id: "r9", flow: "ozellik", status: "done" },
        }),
      ],
    },
  ],
};

describe("WorktreePanel", () => {
  it("lists worktrees and offers cleanup only for clean merged ones, behind a confirm", async () => {
    request.mockImplementation((path: string) =>
      path === "/worktrees" ? Promise.resolve(listing) : Promise.resolve({ removed: "/p/app-done" })
    );
    render(
      <MemoryRouter>
        <WorktreePanel />
      </MemoryRouter>
    );
    const panel = await screen.findByRole("region", { name: "Worktree'ler" });
    const wip = within(panel).getByText("/p/app-wip").closest("tr")!;
    expect(within(wip).getByText("Kirli")).toBeInTheDocument();
    expect(within(wip).getByText("+2 / -0")).toBeInTheDocument();
    expect(within(wip).getByRole("link", { name: "ozellik" })).toHaveAttribute("href", "/flows/r9");
    expect(within(wip).queryByRole("button", { name: /Temizle/ })).toBeNull();

    const done = within(panel).getByText("/p/app-done").closest("tr")!;
    fireEvent.click(within(done).getByRole("button", { name: "Temizle /p/app-done" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("2 yok sayılan dosya da silinecek");
    expect(request).not.toHaveBeenCalledWith("/worktrees/remove", expect.anything());
    fireEvent.click(within(dialog).getByRole("button", { name: "Kaldır" }));
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith("/worktrees/remove", {
        method: "POST",
        body: JSON.stringify({ path: "/p/app-done" }),
      })
    );
  });

  it("renders nothing when no repo has a linked worktree", async () => {
    request.mockResolvedValue({
      repos: [
        { repo: "/p/app", main_branch: "main", worktrees: [listing.repos[0]!.worktrees[0]!!] },
      ],
    });
    const { container } = render(
      <MemoryRouter>
        <WorktreePanel />
      </MemoryRouter>
    );
    await waitFor(() => expect(request).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});
