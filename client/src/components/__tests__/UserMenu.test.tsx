import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import userEvent from "@testing-library/user-event";
import i18n from "../../i18n";
import { AuthProvider, useAuth } from "../../lib/auth";
import { UserMenu } from "../UserMenu";

function mockMe(body: unknown, status = 200) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(body), { status }))
  );
}
const member = { id: "u1", name: "Ayşe", email: "a@x.com", role: "member" };

function Probe() {
  const { can } = useAuth();
  return <span>{can("ayar:yaz") ? "yes" : "no"}</span>;
}
const ui = () => (
  <MemoryRouter>
    <AuthProvider>
      <UserMenu />
      <Probe />
    </AuthProvider>
  </MemoryRouter>
);

describe("UserMenu", () => {
  beforeEach(() => {
    i18n.changeLanguage("tr");
    localStorage.clear();
  });
  afterEach(() => vi.unstubAllGlobals());

  it("shows name, role label and logout", async () => {
    mockMe({ user: member, permissions: ["veri:oku"], multiUser: true });
    render(ui());
    expect(await screen.findByText("Ayşe")).toBeInTheDocument();
    expect(screen.getByText("Üye")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Çıkış" })).toBeInTheDocument();
    expect(screen.getByText("no")).toBeInTheDocument();
  });

  it("stores the Herkes / Benim işlerim switch in localStorage", async () => {
    mockMe({ user: member, permissions: [], multiUser: true });
    render(ui());
    await userEvent.click(await screen.findByRole("button", { name: "Herkes" }));
    expect(localStorage.getItem("cockpit_mine_only")).toBe("false");
    await userEvent.click(screen.getByRole("button", { name: "Benim işlerim" }));
    expect(localStorage.getItem("cockpit_mine_only")).toBe("true");
  });

  it("renders nothing in single-user mode and can() allows everything", async () => {
    mockMe({ user: { id: "system", role: "admin" }, permissions: [], multiUser: false });
    const { container } = render(ui());
    await waitFor(() => expect(screen.getByText("yes")).toBeInTheDocument());
    expect(container.querySelector('[aria-label="Kullanıcı menüsü"]')).toBeNull();
    expect(screen.queryByText("Çıkış")).toBeNull();
  });

  it("navigates to /giris after logout", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    const fetchMock = vi.fn(async (url: string) =>
      url === "/api/auth/logout"
        ? new Response(null, { status: 204 })
        : new Response(JSON.stringify({ user: member, permissions: [], multiUser: true }))
    );
    vi.stubGlobal("fetch", fetchMock);
    render(ui());
    await userEvent.click(await screen.findByRole("button", { name: "Çıkış" }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/giris"));
    expect(fetchMock).toHaveBeenCalledWith("/api/auth/logout", { method: "POST" });
  });

  it("drops this browser's push subscription before logging out", async () => {
    vi.stubGlobal("location", { ...window.location, assign: vi.fn() });
    const unsubscribe = vi.fn(async () => true);
    const sub = { endpoint: "https://push.test/e1", unsubscribe };
    vi.stubGlobal("navigator", {
      ...navigator,
      serviceWorker: {
        ready: Promise.resolve({ pushManager: { getSubscription: async () => sub } }),
      },
    });
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push(`${init?.method ?? "GET"} ${url}`);
        return url === "/api/auth/me"
          ? new Response(JSON.stringify({ user: member, permissions: [], multiUser: true }))
          : new Response("{}");
      })
    );
    render(ui());
    await userEvent.click(await screen.findByRole("button", { name: "Çıkış" }));
    await waitFor(() => expect(calls).toContain("POST /api/auth/logout"));
    expect(unsubscribe).toHaveBeenCalled();
    expect(calls.indexOf("DELETE /api/push/subscribe")).toBeGreaterThan(-1);
    expect(calls.indexOf("DELETE /api/push/subscribe")).toBeLessThan(
      calls.indexOf("POST /api/auth/logout")
    );
  });
});
