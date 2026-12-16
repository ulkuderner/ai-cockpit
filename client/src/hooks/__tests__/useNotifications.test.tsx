import { describe, it, expect, afterEach, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { eventBus } from "../../lib/eventBus";
import { useNotifications } from "../useNotifications";

describe("useNotifications", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it("falls back to a local notification when the server refuses the relay", async () => {
    localStorage.setItem(
      "agent-monitor-notifications",
      JSON.stringify({ enabled: true, onNewSession: true })
    );
    const shown = vi.fn();
    const FakeNotification = Object.assign(
      function (this: unknown, title: string, opts: unknown) {
        shown(title, opts);
      },
      { permission: "granted", requestPermission: vi.fn() }
    );
    vi.stubGlobal("Notification", FakeNotification);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 403 }))
    );
    renderHook(() => useNotifications());
    eventBus.publish({
      type: "session_created",
      data: { id: "abcdef123456", name: "Oturum" },
      timestamp: "",
    } as never);
    await waitFor(() => expect(shown).toHaveBeenCalled());
    expect(shown.mock.calls[0]?.[1]).toMatchObject({ body: "Oturum" });
  });
});
