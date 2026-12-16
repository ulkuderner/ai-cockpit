import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "../../i18n";
import { Users } from "../Users";

const base = {
  active: 1,
  git_username: null,
  last_login_at: null,
  projects: [] as string[],
};
const rows = [
  { ...base, id: "u1", email: "a@x.com", name: "Ayşe", role: "member", all_projects: 1 },
  {
    ...base,
    id: "u2",
    email: "b@x.com",
    name: null,
    role: "lead",
    all_projects: 0,
    projects: ["p1"],
  },
];
let calls: { url: string; init?: RequestInit }[];

beforeEach(() => {
  i18n.changeLanguage("tr");
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (init?.method === "PATCH") {
        return ok({ user: { ...rows[0], ...JSON.parse(String(init.body)) } });
      }
      return ok(url.endsWith("/users/projects") ? { projects: ["p1", "p2"] } : { users: rows });
    })
  );
});

describe("Users", () => {
  it("shows the server message when the last admin guard answers 409", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_u: string, init?: RequestInit) =>
        init?.method === "PATCH"
          ? new Response(
              JSON.stringify({ error: { message: "son etkin yönetici kaldırılamaz" } }),
              {
                status: 409,
              }
            )
          : new Response(
              JSON.stringify(_u.endsWith("/projects") ? { projects: [] } : { users: rows }),
              { status: 200 }
            )
      )
    );
    render(<Users />);
    await userEvent.selectOptions(await screen.findByLabelText("Rol a@x.com"), "viewer");
    expect(await screen.findByRole("alert")).toHaveTextContent("son etkin yönetici kaldırılamaz");
  });

  it("PATCHes the role with the right body", async () => {
    render(<Users />);
    await userEvent.selectOptions(await screen.findByLabelText("Rol a@x.com"), "viewer");
    const patch = calls.find((c) => c.init?.method === "PATCH")!;
    expect(patch.url).toBe("/api/users/u1");
    expect(JSON.parse(String(patch.init!.body))).toEqual({ role: "viewer" });
  });

  it("shows the project list only when all projects is off", async () => {
    render(<Users />);
    await screen.findByLabelText("Rol a@x.com");
    expect(screen.queryByLabelText("Projeler a@x.com")).toBeNull();
    const multi = screen.getByLabelText("Projeler b@x.com");
    expect(multi).toBeInTheDocument();
    await userEvent.click(screen.getByLabelText("Tüm projeler a@x.com"));
    await waitFor(() =>
      expect(JSON.parse(String(calls[calls.length - 1]!.init!.body))).toEqual({
        all_projects: false,
      })
    );
    expect(await screen.findByLabelText("Projeler a@x.com")).toBeInTheDocument();
  });
});
