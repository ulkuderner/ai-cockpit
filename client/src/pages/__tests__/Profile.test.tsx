import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "../../i18n";
import { Profile } from "../Profile";
import { AuthProvider } from "../../lib/auth";

const listed = [
  { id: "t1", label: "dizüstü", created_at: "2026-12-01T10:00:00Z", last_used_at: null },
];
let calls: { url: string; init?: RequestInit }[];

let serverInfo: { fingerprint: string | null; tlsPort: number | null };
let me: unknown;

beforeEach(() => {
  i18n.changeLanguage("tr");
  calls = [];
  serverInfo = { fingerprint: "AB:CD", tlsPort: 4821 };
  me = {
    user: { id: "u", role: "member" },
    permissions: ["veri:oku", "token:kendi"],
    multiUser: true,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      const ok = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
      if (url === "/api/auth/me") return ok(me);
      if (url === "/api/me") return ok({ user: { name: "Ayşe", git_username: "ayse" } });
      if (url === "/api/me/server-info") return ok(serverInfo);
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

const withAuth = () =>
  render(
    <AuthProvider>
      <Profile />
    </AuthProvider>
  );
const mint = async () => {
  await screen.findByText("dizüstü");
  await userEvent.click(screen.getByRole("button", { name: "Yeni token" }));
};

describe("Profile connect command", () => {
  it("omits the fingerprint when the server has none", async () => {
    serverInfo = { fingerprint: null, tlsPort: 4821 };
    render(<Profile />);
    await mint();
    const cmd = (await screen.findByTestId("connect-command")).textContent!;
    expect(cmd).toBe(
      `ai-cockpit-agent connect https://${window.location.hostname}:4821 SECRET-PLAIN`
    );
    expect(cmd).not.toContain("<");
  });

  it("uses the page origin, no port or fingerprint, without an agent TLS listener", async () => {
    serverInfo = { fingerprint: "AB:CD", tlsPort: null };
    render(<Profile />);
    await mint();
    expect((await screen.findByTestId("connect-command")).textContent).toBe(
      `ai-cockpit-agent connect ${window.location.origin} SECRET-PLAIN`
    );
  });
});

describe("Profile for a viewer", () => {
  it("hides the token section", async () => {
    me = { user: { id: "u", role: "viewer" }, permissions: ["veri:oku"], multiUser: true };
    withAuth();
    await screen.findByDisplayValue("Ayşe");
    await waitFor(() => expect(screen.queryByRole("button", { name: "Yeni token" })).toBeNull());
    expect(calls.some((c) => c.url.startsWith("/api/me/tokens"))).toBe(false);
  });
});
