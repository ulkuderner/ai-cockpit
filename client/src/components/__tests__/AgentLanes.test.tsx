/**
 * @file AgentLanes.test.tsx
 * @description Tests for the agent time lanes (markers, parallelism, idle gaps, zoom/pan, lane
 * detail) and the tool latency sparklines.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import i18n from "i18next";

const request = vi.fn();
vi.mock("../../lib/api", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, request: (...a: unknown[]) => request(...a) };
});

import { AgentLanes } from "../AgentLanes";
import { ToolLatencyList, ToolLatencyPanel } from "../ToolLatency";

const T0 = Date.UTC(2026, 11, 9, 10, 0, 0);
const lanes = {
  start: T0,
  end: T0 + 100000,
  maxParallel: 2,
  parallelism: [
    { t: T0, n: 1 },
    { t: T0 + 10000, n: 2 },
    { t: T0 + 40000, n: 1 },
    { t: T0 + 100000, n: 0 },
  ],
  idleGaps: [{ start: T0 + 50000, end: T0 + 90000, ms: 40000 }],
  lanes: [
    {
      id: "m",
      name: "Main",
      type: "main",
      subagentType: null,
      parentId: null,
      status: "completed",
      depth: 0,
      start: T0,
      end: T0 + 100000,
      open: false,
      events: 12,
      markers: [],
    },
    {
      id: "a",
      name: "Explorer",
      type: "subagent",
      subagentType: "Explore",
      parentId: "m",
      status: "error",
      depth: 1,
      start: T0 + 10000,
      end: T0 + 40000,
      open: false,
      events: 5,
      markers: [
        { t: T0 + 20000, kind: "error", type: "APIError", summary: "rate limited", id: 7 },
        { t: T0 + 30000, kind: "warn", type: "Interrupted", summary: null, id: 8 },
      ],
    },
  ],
  latency: [
    {
      tool: "Bash",
      count: 3,
      last: 1500,
      min: 200,
      max: 4000,
      p95: 4000,
      samples: [200, 1500, 4000],
    },
  ],
};

beforeEach(async () => {
  request.mockReset();
  await i18n.changeLanguage("tr");
});

describe("AgentLanes", () => {
  it("draws one lane per agent with error and warning markers", async () => {
    request.mockResolvedValue(lanes);
    render(<AgentLanes sessionId="s1" />);
    expect(await screen.findByRole("button", { name: /Main/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Explorer/ })).toBeTruthy();
    expect(screen.getByLabelText(/Hata: APIError/)).toBeTruthy();
    expect(screen.getByLabelText(/Uyarı: Interrupted/)).toBeTruthy();
    expect(request.mock.calls[0]?.[0]).toMatch(/^\/sessions\/s1\/lanes/);
  });

  it("shows the parallelism peak and idle gaps", async () => {
    request.mockResolvedValue(lanes);
    render(<AgentLanes sessionId="s1" />);
    expect(await screen.findByText(/En fazla 2 paralel/)).toBeTruthy();
    expect(screen.getAllByTestId("idle-gap")).toHaveLength(1);
    expect(screen.getByText(/1 boşta aralık/)).toBeTruthy();
  });

  it("opens the lane detail on click", async () => {
    request.mockResolvedValue(lanes);
    render(<AgentLanes sessionId="s1" />);
    fireEvent.click(await screen.findByRole("button", { name: /Explorer/ }));
    const detail = screen.getByTestId("lane-detail");
    expect(within(detail).getByText("Explore")).toBeTruthy();
    expect(within(detail).getByText("rate limited")).toBeTruthy();
    expect(within(detail).getByText("30s")).toBeTruthy(); // duration
  });

  it("zooms and pans the visible window", async () => {
    request.mockResolvedValue(lanes);
    render(<AgentLanes sessionId="s1" />);
    const chart = await screen.findByTestId("lanes-chart");
    expect(chart.getAttribute("data-span")).toBe("100000");
    fireEvent.click(screen.getByRole("button", { name: "Yakınlaştır" }));
    expect(chart.getAttribute("data-span")).toBe("50000");
    expect(chart.getAttribute("data-from")).toBe(String(T0 + 25000));
    fireEvent.click(screen.getByRole("button", { name: "Sağa kaydır" }));
    expect(Number(chart.getAttribute("data-from"))).toBeGreaterThan(T0 + 25000);
    // Never pans past the end.
    for (let i = 0; i < 10; i++)
      fireEvent.click(screen.getByRole("button", { name: "Sağa kaydır" }));
    expect(chart.getAttribute("data-from")).toBe(String(T0 + 50000));
    fireEvent.click(screen.getByRole("button", { name: "Sıfırla" }));
    expect(chart.getAttribute("data-span")).toBe("100000");
  });

  it("renders the session's tool latency", async () => {
    request.mockResolvedValue(lanes);
    render(<AgentLanes sessionId="s1" />);
    expect(await screen.findByText("Bash")).toBeTruthy();
  });

  it("says when there are no agents", async () => {
    request.mockResolvedValue({ ...lanes, lanes: [], parallelism: [], idleGaps: [], latency: [] });
    render(<AgentLanes sessionId="s1" />);
    expect(await screen.findByText(/Bu oturumda ajan kaydı yok/)).toBeTruthy();
  });
});

describe("ToolLatency", () => {
  it("lists last, p95, min and max with a sparkline", () => {
    render(<ToolLatencyList tools={lanes.latency} />);
    const row = screen.getByText("Bash").closest("tr")!;
    expect(within(row).getByText("1.5s")).toBeTruthy();
    expect(within(row).getAllByText("4.0s")).toHaveLength(2); // p95 and max
    expect(within(row).getByText("200ms")).toBeTruthy();
    const line = row.querySelector("polyline")!;
    expect(line.getAttribute("points")!.trim().split(" ")).toHaveLength(3);
  });

  it("panel fetches the window and refetches on change", async () => {
    request.mockResolvedValue({ hours: 24, tools: lanes.latency });
    render(<ToolLatencyPanel />);
    expect(await screen.findByText("Bash")).toBeTruthy();
    expect(request.mock.calls[0]?.[0]).toMatch(/^\/analytics\/tool-latency\?hours=24/);
    fireEvent.click(screen.getByRole("button", { name: "7 gün" }));
    await waitFor(() =>
      expect(request.mock.calls.some(([p]) => /hours=168/.test(p as string))).toBe(true)
    );
  });
});
