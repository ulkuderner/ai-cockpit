/**
 * @file HeadroomCard.test.tsx
 * @description Settings card for the Headroom proxy: status badge per port owner, consent before the first start, and the start POST carrying confirm.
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

import { HeadroomCard } from "../../components/HeadroomCard";

const base = {
  engine: { path: "/py", version: "0.45.0", present: true },
  port6767: "free",
  healthy: false,
  legacy8787: false,
  globalRouting: "off",
  installed: false,
  agentFile: "/Users/x/Library/LaunchAgents/net.ai-cockpit.headroom.plist",
  config: {
    enabled: true,
    autoStart: true,
    globalRouting: false,
    learnAfterFlow: true,
    learnModel: null,
    python: null,
  },
};

describe("HeadroomCard", () => {
  beforeEach(async () => {
    request.mockReset();
    await i18n.changeLanguage("tr");
  });

  it("says the proxy runs in Headroom.app and offers no start", async () => {
    request.mockResolvedValue({ ...base, port6767: "headroom-app", healthy: true });
    render(<HeadroomCard />);
    expect(await screen.findByText("Headroom.app'te çalışıyor")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Başlat" })).toBeNull();
  });

  it("shows 'Motor yok' when the engine is missing", async () => {
    request.mockResolvedValue({ ...base, engine: { path: "/py", version: null, present: false } });
    render(<HeadroomCard />);
    expect(await screen.findByText("Motor yok")).toBeTruthy();
  });

  it("asks before the first start and posts confirm only after the user agrees", async () => {
    request.mockResolvedValue(base);
    render(<HeadroomCard />);
    fireEvent.click(await screen.findByRole("button", { name: "Başlat" }));
    expect(await screen.findByText(base.agentFile)).toBeTruthy();
    expect(request).not.toHaveBeenCalledWith("/headroom/start", expect.anything());
    fireEvent.click(screen.getByRole("button", { name: "Onayla ve başlat" }));
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith("/headroom/start", {
        method: "POST",
        body: JSON.stringify({ confirm: true }),
      })
    );
  });

  it("warns about the legacy 8787 proxy", async () => {
    request.mockResolvedValue({ ...base, legacy8787: true });
    render(<HeadroomCard />);
    expect(await screen.findByText(/8787/)).toBeTruthy();
  });
});

describe("global routing", () => {
  beforeEach(async () => {
    request.mockReset();
    await i18n.changeLanguage("tr");
  });
  it("lists the files and posts on:true with confirm only after the user agrees", async () => {
    const st = {
      ...base,
      port6767: "cockpit",
      healthy: true,
      routingPlan: {
        writes: [{ file: "/Users/x/.claude/settings.json", change: "env" }],
        conflict: null,
      },
    };
    request.mockResolvedValue(st);
    render(<HeadroomCard />);
    fireEvent.click(await screen.findByRole("button", { name: "Tüm oturumları yönlendir" }));
    expect(await screen.findByText("/Users/x/.claude/settings.json")).toBeTruthy();
    expect(request).not.toHaveBeenCalledWith("/headroom/routing", expect.anything());
    fireEvent.click(screen.getByRole("button", { name: "Onayla ve yönlendir" }));
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith("/headroom/routing", {
        method: "POST",
        body: JSON.stringify({ on: true, confirm: true }),
      })
    );
  });

  it("shows a foreign base URL as a conflict and offers nothing", async () => {
    request.mockResolvedValue({
      ...base,
      globalRouting: "foreign",
      routingPlan: { writes: [], conflict: { file: "/s.json", current: "https://gw" } },
    });
    render(<HeadroomCard />);
    expect(await screen.findByText(/https:\/\/gw/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Tüm oturumları yönlendir" })).toBeNull();
  });
});
