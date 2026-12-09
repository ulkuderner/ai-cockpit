/**
 * @file AddonsPanel.test.tsx
 * @description Addons panel: installed state per addon, and install only after the user saw the exact commands and confirmed.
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

import { AddonsPanel } from "../../components/AddonsPanel";

const data = {
  addons: [
    {
      id: "rtk",
      name: "RTK",
      source: "https://github.com/rtk-ai/rtk",
      installed: true,
      commands: [["brew", "install", "rtk"]],
    },
    {
      id: "caveman",
      name: "Caveman",
      source: "https://github.com/JuliusBrussee/caveman",
      installed: false,
      commands: [["claude", "plugin", "install", "caveman@caveman"]],
    },
  ],
  mcpHeadroom: true,
  rtkHook: false,
};

beforeEach(async () => {
  request.mockReset();
  request.mockResolvedValue(data);
  await i18n.changeLanguage("tr");
});

describe("AddonsPanel", () => {
  it("shows state and installs only after confirm", async () => {
    render(<AddonsPanel />);
    expect(await screen.findByText("RTK")).toBeTruthy();
    expect(screen.getByText(/rtk hook'u yok/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Kur: Caveman" }));
    expect(screen.getByText("claude plugin install caveman@caveman")).toBeTruthy();
    expect(request).not.toHaveBeenCalledWith("/headroom/addons/caveman/install", expect.anything());
    fireEvent.click(screen.getByRole("button", { name: "Onayla ve kur" }));
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith("/headroom/addons/caveman/install", {
        method: "POST",
        body: JSON.stringify({ confirm: true }),
      })
    );
  });
});
