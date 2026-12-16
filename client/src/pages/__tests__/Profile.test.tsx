import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "../../i18n";
import { Profile } from "../Profile";

const listed = [
  { id: "t1", label: "dizüstü", created_at: "2026-12-01T10:00:00Z", last_used_at: null },
];
let calls: { url: string; init?: RequestInit }[];

beforeEach(() => {
  i18n.changeLanguage("tr");
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      const ok = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
      if (url === "/api/me") return ok({ user: { name: "Ayşe", git_username: "ayse" } });
      if (url === "/api/me/server-info") return ok({ fingerprint: "AB:CD" });
      if (url === "/api/me/tokens" && init?.method === "POST")
        return ok({ id: "t2", token: "SECRET-PLAIN", label: "yeni" }, 201);
      if (url === "/api/me/tokens") return ok({ tokens: listed });
      return ok({ ok: true });
    })
  );
});

describe("Profile", () => {
  it("shows the plain token and connect command once, not after a refresh", async () => {
    const { unmount } = render(<Profile />);
    await screen.findByText("dizüstü");
    await userEvent.click(screen.getByRole("button", { name: "Yeni token" }));
    expect(await screen.findByTestId("plain-token")).toHaveTextContent("SECRET-PLAIN");
    expect(screen.getByTestId("connect-command")).toHaveTextContent(
      `ai-cockpit-agent connect https://${window.location.hostname}:4821 SECRET-PLAIN AB:CD`
    );
    unmount();
    render(<Profile />);
    await screen.findByText("dizüstü");
    expect(screen.queryByText(/SECRET-PLAIN/)).toBeNull();
  });

  it("revokes with DELETE", async () => {
    render(<Profile />);
    await userEvent.click(await screen.findByRole("button", { name: "İptal et dizüstü" }));
    await waitFor(() =>
      expect(calls.some((c) => c.url === "/api/me/tokens/t1" && c.init?.method === "DELETE")).toBe(
        true
      )
    );
  });
});
