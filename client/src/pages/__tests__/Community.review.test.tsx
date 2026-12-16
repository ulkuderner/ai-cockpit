/**
 * @file Community.review.test.tsx
 * @description Reviewer panel: cloud reviewers are not rendered on a local-only repo, Onayla is disabled on an engel verdict, posting needs the preview first, the auto-merge row follows the label, and model output is plain text.
 * @author Caglar Ulkuderner
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, act, screen, fireEvent, waitFor } from "@testing-library/react";
import i18n from "i18next";

const perms = vi.hoisted(() => ({ allowed: new Set<string>(["onay:kendi", "onay:ver"]) }));
vi.mock("../../lib/auth", () => ({
  useAuth: () => ({ can: (p: string) => perms.allowed.has(p) }),
}));

vi.mock("../../lib/cockpit", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    cockpit: {
      taskReview: vi.fn(),
      reviewComment: vi.fn(() =>
        Promise.resolve({ comment: "Yorum metni", review_name: "PR", already_posted: false })
      ),
      postReview: vi.fn(() => Promise.resolve({ url: "https://example.test/c/1" })),
      decideReview: vi.fn(),
      runTaskReview: vi.fn(),
    },
  };
});

import { TaskReviewPanel } from "../Community";
import { cockpit } from "../../lib/cockpit";

const task = { number: 7, pr: { url: "https://example.test/pr/7" } } as never;

function record(over: Record<string, unknown> = {}, review: Record<string, unknown> = {}) {
  return {
    number: 7,
    reviewer: "ollama",
    fallback: false,
    model: "m",
    review: { verdict: "bulgu", summary: "ozet", findings: [], ...review },
    costUsd: null,
    truncated: false,
    files: [],
    autoMerge: { flagged: false, eligible: false, reasons: [], ciGreen: null },
    status: "bekliyor",
    posted: false,
    posted_url: null,
    ...over,
  };
}

async function open(label: string, rec: unknown) {
  vi.mocked(cockpit.taskReview).mockResolvedValue({ record: rec, label, explicit: true } as never);
  await act(async () => {
    render(<TaskReviewPanel task={task} onClose={() => {}} />);
  });
}

beforeEach(() => {
  perms.allowed = new Set(["onay:kendi", "onay:ver"]);
  vi.clearAllMocks();
  i18n.changeLanguage("tr");
});

describe("TaskReviewPanel", () => {
  it("hides cloud reviewers on local-only and disables Onayla on engel", async () => {
    await open(
      "local-only",
      record(
        {},
        {
          verdict: "engel",
          findings: [
            { type: "talimat", severity: "yuksek", file: "a.md", line: null, message: "m" },
          ],
        }
      )
    );
    expect(screen.queryByRole("option", { name: /Claude|Codex/ })).toBeNull();
    expect(screen.getByRole("option", { name: /Ollama/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Onayla" })).toBeDisabled();
    expect(screen.getByText(/ajana yönelik talimat/i)).toBeInTheDocument();
  });

  it("posts only after the preview and a separate confirm", async () => {
    await open("cloud-ok", record());
    fireEvent.click(screen.getByRole("button", { name: "Yorumu PR'a yaz" }));
    expect(await screen.findByText("Yorum metni")).toBeInTheDocument();
    expect(cockpit.reviewComment).toHaveBeenCalledTimes(1);
    expect(cockpit.postReview).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Onayla ve yaz" }));
    await waitFor(() =>
      expect(cockpit.postReview).toHaveBeenCalledWith(7, "https://example.test/pr/7")
    );
    expect(cockpit.postReview).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/Yorum yazıldı/)).toBeInTheDocument();
  });

  it("shows the auto-merge row only for cloud-ok and flagged", async () => {
    const flagged = record({
      autoMerge: { flagged: true, eligible: false, reasons: ["ci yok"], ciGreen: null },
    });
    await open("local-only", flagged);
    expect(screen.queryByText(/Otomatik birleştirme/)).toBeNull();
  });

  it("shows the auto-merge reasons for cloud-ok", async () => {
    await open(
      "cloud-ok",
      record({ autoMerge: { flagged: true, eligible: false, reasons: ["ci yok"], ciGreen: null } })
    );
    expect(screen.getByText(/Uygun değil: ci yok/)).toBeInTheDocument();
    expect(screen.getByText(/merkez kurulunca/)).toBeInTheDocument();
  });

  it("renders model output as text, never as HTML", async () => {
    await open("cloud-ok", record({}, { summary: "<img src=x onerror=alert(1)>" }));
    expect(screen.getByText("<img src=x onerror=alert(1)>")).toBeInTheDocument();
    expect(document.querySelector("img")).toBeNull();
  });

  it("hides Onayla and Reddet without onay:ver", async () => {
    perms.allowed = new Set(["onay:kendi"]);
    await open("local-only", record());
    expect(screen.queryByRole("button", { name: "Onayla" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Reddet" })).toBeNull();
  });
});
