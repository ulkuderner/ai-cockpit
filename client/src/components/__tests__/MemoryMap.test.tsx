/**
 * @file MemoryMap.test.tsx
 * @description Memory map: one dot per instruction/memory file, colored by project, sized by read
 * count; clicking a dot shows path, project, reads, last read and size.
 * @author Caglar Ulkuderner
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import i18n from "i18next";

const request = vi.fn();
vi.mock("../../lib/api", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, request: (...a: unknown[]) => request(...a) };
});

import { MemoryMap } from "../MemoryMap";

const file = (p: string, project: string, reads: number, extra = {}) => ({
  path: p,
  source: "project",
  project,
  bytes: 4000,
  tokens: 1000,
  mtime: "2026-12-01T10:00:00.000Z",
  reads,
  last_read_at: reads ? "2026-12-09 10:00:00" : null,
  name: null,
  description: null,
  ...extra,
});

beforeEach(async () => {
  request.mockReset();
  await i18n.changeLanguage("tr");
});

describe("MemoryMap", () => {
  it("draws a dot per file, larger for more reads, and shows details on click", async () => {
    request.mockResolvedValue({
      days: 30,
      truncated: false,
      files: [
        file("/h/app/CLAUDE.md", "app", 9),
        file("/h/.claude/projects/x/memory/notes.md", "app", 0, {
          source: "memory",
          name: "Deploy notes",
        }),
        file("/h/web/AGENTS.md", "web", 2),
      ],
    });
    render(<MemoryMap />);
    const big = await screen.findByRole("button", { name: /CLAUDE\.md/ });
    const small = screen.getByRole("button", { name: /notes\.md/ });
    expect(screen.getAllByRole("button", { name: /\.md/ })).toHaveLength(3);
    expect(Number(big.getAttribute("r"))).toBeGreaterThan(Number(small.getAttribute("r")));
    expect(request).toHaveBeenCalledWith("/memory-map?days=30");
    expect(screen.getByText("Ayrıntı için bir noktaya tıkla.")).toBeTruthy();

    fireEvent.click(big);
    const detail = screen.getByRole("region", { name: "Dosya ayrıntısı" });
    expect(detail.textContent).toContain("/h/app/CLAUDE.md");
    expect(detail.textContent).toContain("9");
    expect(detail.textContent).toContain("app");

    fireEvent.keyDown(small, { key: "Enter" });
    expect(screen.getByRole("region", { name: "Dosya ayrıntısı" }).textContent).toContain(
      "Deploy notes"
    );
  });

  it("is one tab stop with arrow-key movement, visible focus and Space to select", async () => {
    request.mockResolvedValue({
      days: 30,
      truncated: false,
      files: [file("/h/a/CLAUDE.md", "a", 1), file("/h/b/AGENTS.md", "b", 1)],
    });
    render(<MemoryMap />);
    await screen.findAllByRole("button", { name: /\.md/ });
    const dots = () => screen.getAllByRole("button", { name: /\.md/ });
    expect(dots().map((d) => d.getAttribute("tabindex"))).toEqual(["0", "-1"]);
    expect(dots()[0]!.getAttribute("class")).toMatch(/focus-visible:stroke/);

    dots()[0]!.focus();
    fireEvent.keyDown(dots()[0]!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(dots()[1]);
    expect(dots().map((d) => d.getAttribute("tabindex"))).toEqual(["-1", "0"]);
    fireEvent.keyDown(dots()[1]!, { key: "ArrowRight" }); // wraps
    expect(document.activeElement).toBe(dots()[0]);
    fireEvent.keyDown(dots()[0]!, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(dots()[1]);

    fireEvent.keyDown(dots()[1]!, { key: " " });
    expect(dots()[1]!.getAttribute("aria-pressed")).toBe("true");
  });

  it("renders nothing without files", async () => {
    request.mockResolvedValue({ days: 30, truncated: false, files: [] });
    const { container } = render(<MemoryMap />);
    await Promise.resolve();
    expect(container.textContent).toBe("");
  });
});
