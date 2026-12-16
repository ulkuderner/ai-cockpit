import { describe, it, expect, afterEach, vi } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { AuthProvider } from "../auth";
import { cockpit } from "../cockpit";

describe("cockpit file downloads on 401", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("multi-user: goes to /giris instead of opening the token gate", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, pathname: "/", assign });
    const gate = vi.fn();
    window.addEventListener("cockpit:unauthorized", gate);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url === "/api/auth/me"
          ? new Response(JSON.stringify({ user: { id: "u1" }, permissions: [], multiUser: true }))
          : new Response("{}", { status: 401 })
      )
    );
    const { findByText } = render(
      <AuthProvider>
        <span>hazır</span>
      </AuthProvider>
    );
    await findByText("hazır");
    await waitFor(async () => {
      await expect(cockpit.flowFile("r1", "a.txt")).rejects.toThrow("HTTP 401");
      expect(assign).toHaveBeenCalledWith("/giris");
    });
    expect(gate).not.toHaveBeenCalled();
    window.removeEventListener("cockpit:unauthorized", gate);
  });
});
