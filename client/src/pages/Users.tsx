/** @file Users.tsx - admin table: role, active, git username, project access (every change PATCHes /api/users/:id). */
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { request } from "../lib/api";

interface Row {
  id: string;
  email: string;
  name: string | null;
  role: "admin" | "lead" | "member" | "viewer";
  active: number | boolean;
  git_username: string | null;
  all_projects: number | boolean;
  last_login_at?: string | null;
  projects: string[];
}

const ROLES = ["admin", "lead", "member", "viewer"] as const;

export function Users() {
  const { t } = useTranslation("auth");
  const [rows, setRows] = useState<Row[]>([]);
  const [projects, setProjects] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    Promise.all([
      request<{ users: Row[] }>("/users"),
      request<{ projects: string[] }>("/users/projects"),
    ])
      .then(([u, p]) => {
        setRows(u.users);
        setProjects(p.projects);
      })
      .catch(() => setError(t("users.loadError")));
  }, [t]);
  useEffect(load, [load]);

  async function save(id: string, patch: Record<string, unknown>) {
    setError(null);
    try {
      const { user } = await request<{ user: Row }>(`/users/${id}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      setRows((rs) => rs.map((r) => (r.id === id ? user : r)));
    } catch (e) {
      // The server's own message (e.g. last-admin guard, 409) is Turkish.
      setError(e instanceof Error ? e.message : t("users.saveError"));
      load();
    }
  }

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">{t("users.title")}</h1>
      {error && (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      )}
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-gray-400">
              {["email", "name", "role", "active", "git", "lastLogin", "allProjects"].map((k) => (
                <th key={k} className="px-2 py-1 font-medium">
                  {t(`users.${k}`)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-t border-border align-top">
                <td className="px-2 py-1.5">{r.email}</td>
                <td className="px-2 py-1.5">{r.name || ""}</td>
                <td className="px-2 py-1.5">
                  <select
                    aria-label={`${t("users.role")} ${r.email}`}
                    className="input"
                    value={r.role}
                    onChange={(e) => save(r.id, { role: e.target.value })}
                  >
                    {ROLES.map((k) => (
                      <option key={k} value={k}>
                        {t(`roles.${k}`)}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="px-2 py-1.5">
                  <input
                    type="checkbox"
                    aria-label={`${t("users.active")} ${r.email}`}
                    checked={!!r.active}
                    onChange={(e) => save(r.id, { active: e.target.checked })}
                  />
                </td>
                <td className="px-2 py-1.5">
                  <input
                    aria-label={`${t("users.git")} ${r.email}`}
                    key={r.git_username ?? ""}
                    className="input font-mono"
                    defaultValue={r.git_username ?? ""}
                    onBlur={(e) => {
                      const v = e.target.value.trim() || null;
                      if (v !== (r.git_username ?? null)) save(r.id, { git_username: v });
                    }}
                  />
                </td>
                <td className="px-2 py-1.5 text-gray-400">
                  {r.last_login_at ? new Date(r.last_login_at).toLocaleString() : t("users.never")}
                </td>
                <td className="px-2 py-1.5">
                  <input
                    type="checkbox"
                    aria-label={`${t("users.allProjects")} ${r.email}`}
                    checked={!!r.all_projects}
                    onChange={(e) => save(r.id, { all_projects: e.target.checked })}
                  />
                  {!r.all_projects && (
                    <select
                      multiple
                      aria-label={`${t("users.projects")} ${r.email}`}
                      className="input mt-1 block min-w-48"
                      value={r.projects}
                      onChange={(e) =>
                        save(r.id, {
                          projects: Array.from(e.target.selectedOptions, (o) => o.value),
                        })
                      }
                    >
                      {[...new Set([...projects, ...r.projects])].map((k) => (
                        <option key={k} value={k}>
                          {k}
                        </option>
                      ))}
                    </select>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
