import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { AuthProvider } from "../../lib/auth";
import { RequireMulti } from "../RequireMulti";

function at(me: unknown, perm?: string) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(me), { status: 200 }))
  );
  render(
    <MemoryRouter initialEntries={["/x"]}>
      <AuthProvider>
        <Routes>
          <Route path="/" element={<span>home</span>} />
          <Route
            path="/x"
            element={
              <RequireMulti perm={perm}>
                <span>secret</span>
              </RequireMulti>
            }
          />
        </Routes>
      </AuthProvider>
    </MemoryRouter>
  );
}
const user = { id: "u", role: "member" };

describe("RequireMulti", () => {
  it("redirects home in single-user mode", async () => {
    at({ user: null, permissions: [], multiUser: false });
    expect(await screen.findByText("home")).toBeInTheDocument();
  });
  it("redirects without the required permission", async () => {
    at({ user, permissions: ["veri:oku"], multiUser: true }, "kullanici:yonet");
    expect(await screen.findByText("home")).toBeInTheDocument();
  });
  it("renders with the permission", async () => {
    at({ user, permissions: ["kullanici:yonet"], multiUser: true }, "kullanici:yonet");
    expect(await screen.findByText("secret")).toBeInTheDocument();
  });
});
