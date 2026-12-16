/** @file Profile.tsx - own name/git username and agent tokens (plain token shown once, with the connect command). */
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { request } from "../lib/api";
import { useAuth } from "../lib/auth";

interface Tok {
  id: string;
  label: string | null;
  created_at: string;
  last_used_at: string | null;
  revoked_at?: string | null;
}
interface Me {
  name: string | null;
  git_username: string | null;
}

const when = (v: string | null) => (v ? new Date(v).toLocaleString() : "-");

export function Profile() {
  const { t } = useTranslation("auth");
  const { can, ready } = useAuth();
  const tokensAllowed = ready && can("token:kendi");
  const [name, setName] = useState("");
  const [git, setGit] = useState("");
  const [saved, setSaved] = useState(false);
  const [tokens, setTokens] = useState<Tok[]>([]);
  const [label, setLabel] = useState("");
  const [fresh, setFresh] = useState<string | null>(null);
  const [info, setInfo] = useState<{ fingerprint: string | null; tlsPort: number | null }>({
    fingerprint: null,
    tlsPort: null,
  });
  const [error, setError] = useState<string | null>(null);

  const loadTokens = useCallback(
    () =>
      request<{ tokens: Tok[] }>("/me/tokens")
        .then((r) => setTokens(r.tokens.filter((k) => !k.revoked_at)))
        .catch(() => setError(t("profile.error"))),
    [t]
  );
  useEffect(() => {
    request<{ user: Me }>("/me")
      .then((r) => {
        setName(r.user.name ?? "");
        setGit(r.user.git_username ?? "");
      })
      .catch(() => setError(t("profile.error")));
    if (tokensAllowed) {
      request<typeof info>("/me/server-info")
        .then(setInfo)
        .catch(() => {});
      loadTokens();
    }
  }, [loadTokens, t, tokensAllowed]);

  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : t("profile.error"));
    }
  };

  const saveProfile = () =>
    run(async () => {
      await request("/me", {
        method: "PATCH",
        body: JSON.stringify({ name: name.trim() || null, git_username: git.trim() || null }),
      });
      setSaved(true);
    });
  const create = () =>
    run(async () => {
      const r = await request<{ token: string }>("/me/tokens", {
        method: "POST",
        body: JSON.stringify({ label: label.trim() || null }),
      });
      setFresh(r.token);
      setLabel("");
      await loadTokens();
    });
  const revoke = (id: string) =>
    run(async () => {
      await request(`/me/tokens/${id}`, { method: "DELETE" });
      await loadTokens();
    });

  // Agent pins the TLS certificate (listener port + fingerprint). Behind a proxy with a public
  // certificate the agent only trusts system CAs for *.ts.net hosts, so elsewhere show a note.
  const { hostname, origin } = window.location;
  let command: string | null = null;
  if (fresh) {
    if (info.tlsPort) {
      command =
        `ai-cockpit-agent connect https://${hostname}:${info.tlsPort} ${fresh}` +
        (info.fingerprint ? ` ${info.fingerprint}` : "");
    } else if (hostname.endsWith(".ts.net")) {
      command = `ai-cockpit-agent connect ${origin} ${fresh}`;
    }
  }

  return (
    <div className="space-y-6 max-w-3xl">
      <h1 className="text-xl font-semibold">{t("profile.title")}</h1>
      {error && (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      )}
      <section className="space-y-2">
        <label className="block text-xs text-gray-400">
          {t("profile.name")}
          <input
            className="input w-full mt-1"
            value={name}
            onChange={(e) => (setName(e.target.value), setSaved(false))}
          />
        </label>
        <label className="block text-xs text-gray-400">
          {t("profile.git")}
          <input
            className="input w-full mt-1 font-mono"
            value={git}
            onChange={(e) => (setGit(e.target.value), setSaved(false))}
          />
        </label>
        <button type="button" className="btn-primary" onClick={saveProfile}>
          {t("profile.save")}
        </button>
        {saved && <span className="ml-2 text-xs text-gray-400">{t("profile.saved")}</span>}
      </section>
      {tokensAllowed && (
        <section className="space-y-2">
          <h2 className="text-sm font-medium">{t("profile.tokens")}</h2>
          <div className="flex gap-2">
            <input
              aria-label={t("profile.label")}
              className="input"
              placeholder={t("profile.newLabelPlaceholder")}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
            <button type="button" className="btn-primary" onClick={create}>
              {t("profile.newToken")}
            </button>
          </div>
          {fresh && (
            <div role="status" className="rounded-lg border border-border p-3 space-y-2">
              <p className="text-xs text-amber-300">{t("profile.once")}</p>
              <code data-testid="plain-token" className="block break-all text-xs">
                {fresh}
              </code>
              {command ? (
                <>
                  <p className="text-xs text-gray-400">{t("profile.command")}</p>
                  <code data-testid="connect-command" className="block break-all text-xs">
                    {command}
                  </code>
                  <button
                    type="button"
                    className="text-xs text-gray-300 underline"
                    onClick={() => navigator.clipboard?.writeText(command)}
                  >
                    {t("profile.copy")}
                  </button>
                </>
              ) : (
                <p data-testid="connect-note" className="text-xs text-gray-400">
                  {t("profile.noAgentListener")}
                </p>
              )}
            </div>
          )}
          {tokens.length === 0 ? (
            <p className="text-sm text-gray-400">{t("profile.empty")}</p>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-gray-400">
                  <th className="py-1 font-medium">{t("profile.label")}</th>
                  <th className="py-1 font-medium">{t("profile.created")}</th>
                  <th className="py-1 font-medium">{t("profile.lastUsed")}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {tokens.map((k) => (
                  <tr key={k.id} className="border-t border-border">
                    <td className="py-1.5">{k.label || "-"}</td>
                    <td className="py-1.5">{when(k.created_at)}</td>
                    <td className="py-1.5">{when(k.last_used_at)}</td>
                    <td className="py-1.5 text-right">
                      <button
                        type="button"
                        className="text-xs text-red-400"
                        aria-label={`${t("profile.revoke")} ${k.label || k.id}`}
                        onClick={() => revoke(k.id)}
                      >
                        {t("profile.revoke")}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}
    </div>
  );
}
