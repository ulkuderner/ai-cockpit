import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import i18n from "../../i18n";
import { AuthProvider, useAuth } from "../auth";
import { request } from "../api";
import { AnswerForm } from "../../components/decisions/AnswerForm";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const SESSION_401 = { error: { code: "EUNAUTHORIZED", message: "oturum açmanız gerekiyor" } };
const TOKEN_401 = {
  error: { code: "EUNAUTHORIZED", message: "missing or invalid dashboard token" },
};

function Probe() {
  const { multiUser, ready } = useAuth();
  return <span>{ready ? (multiUser ? "multi" : "single") : "wait"}</span>;
}

describe("auth client", () => {
  beforeEach(() => {
    i18n.changeLanguage("tr");
    localStorage.clear();
  });
  afterEach(() => vi.unstubAllGlobals());

  it("sends the dashboard token on /me and a token 401 stays single-user (token gate flow)", async () => {
    localStorage.setItem("dashboard_token", "secret");
    const f = vi.fn(async () => json(TOKEN_401, 401));
    vi.stubGlobal("fetch", f);
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );
    await waitFor(() => expect(screen.getByText("single")).toBeInTheDocument());
    const init = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(init[1].headers).toEqual({ "x-dashboard-token": "secret" });
  });

  it("a session 401 means multi-user", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json(SESSION_401, 401))
    );
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );
    await waitFor(() => expect(screen.getByText("multi")).toBeInTheDocument());
  });

  it("adds owner=me to the run, flow and board lists when multi-user and mine is on", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (u: string) => {
        urls.push(u);
        if (u === "/api/auth/me")
          return json({ user: { id: "u", role: "member" }, permissions: [], multiUser: true });
        return json({});
      })
    );
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );
    await waitFor(() => expect(screen.getByText("multi")).toBeInTheDocument());
    for (const p of ["/run", "/run/history?limit=5", "/flows?repo=x", "/community/board"])
      await request(p);
    await request("/flows/abc");
    expect(urls.slice(1)).toEqual([
      "/api/run?owner=me",
      "/api/run/history?limit=5&owner=me",
      "/api/flows?repo=x&owner=me",
      "/api/community/board?owner=me",
      "/api/flows/abc",
    ]);
  });

  it("does not redirect on 401 while already on /giris", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, pathname: "/giris", assign });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (u: string) =>
        u === "/api/auth/me" ? json(SESSION_401, 401) : json(SESSION_401, 401)
      )
    );
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );
    await waitFor(() => expect(screen.getByText("multi")).toBeInTheDocument());
    await expect(request("/run")).rejects.toThrow();
    expect(assign).not.toHaveBeenCalled();
  });

  it("hides the answer form without onay:kendi", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        json({ user: { id: "v", role: "viewer" }, permissions: ["veri:oku"], multiUser: true })
      )
    );
    const ui = (
      <AuthProvider>
        <Probe />
        <AnswerForm runId="r" qid="q" index={0} question="Soru?" options={[]} onDone={() => {}} />
      </AuthProvider>
    );
    const { container } = render(ui);
    await waitFor(() => expect(screen.getByText("multi")).toBeInTheDocument());
    expect(container.querySelector("form")).toBeNull();
  });
});
