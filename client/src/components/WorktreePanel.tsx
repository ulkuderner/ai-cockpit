/**
 * @file WorktreePanel.tsx
 * @description Dashboard card listing the git worktrees of repos the cockpit knows (GET /api/worktrees): path, branch, ahead/behind, dirty, merged, age and the flow run that worked there. Clean merged worktrees get a cleanup button that runs `git worktree remove` (never --force, the branch stays) after a ConfirmModal.
 * @author Caglar Ulkuderner
 */

import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import { GitBranch } from "lucide-react";
import { request } from "../lib/api";
import { timeAgo } from "../lib/format";
import { ConfirmModal } from "./ConfirmModal";
import { Chip } from "./decisions/Rows";

interface Worktree {
  path: string;
  branch: string | null;
  main: boolean;
  detached: boolean;
  locked: boolean;
  missing: boolean;
  dirty: boolean | null;
  base: string | null;
  ahead: number | null;
  behind: number | null;
  merged: boolean;
  ignored: number | null;
  created_at: string | null;
  run: { id: string; flow: string; status: string } | null;
  busy: boolean;
  removable: boolean;
}
interface WorktreeRepo {
  repo: string;
  main_branch: string | null;
  worktrees: Worktree[];
  error?: string;
}

const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent";
const SMALL = `rounded-md bg-surface-4 px-2 py-1 text-xs text-gray-200 hover:bg-surface-5 disabled:opacity-50 ${FOCUS}`;

export function WorktreePanel() {
  const { t } = useTranslation("cockpit");
  const [repos, setRepos] = useState<WorktreeRepo[] | null>(null);
  const [target, setTarget] = useState<Worktree | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(
    () =>
      request<{ repos: WorktreeRepo[] }>("/worktrees")
        .then((d) => setRepos(d.repos))
        .catch(() => {}),
    []
  );
  useEffect(() => {
    void load();
  }, [load]);

  const shown = (repos ?? []).filter((r) => r.worktrees.some((w) => !w.main));
  if (!shown.length) return null;

  const remove = async () => {
    if (!target) return;
    setBusy(true);
    try {
      await request("/worktrees/remove", {
        method: "POST",
        body: JSON.stringify({ path: target.path }),
      });
      setErr(null);
      setTarget(null);
      await load();
    } catch (e) {
      setErr(t("worktrees.removeFailed", { message: (e as Error).message }));
      setTarget(null);
    } finally {
      setBusy(false);
    }
  };

  const status = (w: Worktree) => {
    const chips: Array<[string, "ok" | "warn" | "bad" | "plain"]> = [];
    if (w.main) chips.push([t("worktrees.main"), "plain"]);
    if (w.missing) chips.push([t("worktrees.missing"), "bad"]);
    else if (w.dirty) chips.push([t("worktrees.dirty"), "warn"]);
    else if (w.dirty === false) chips.push([t("worktrees.clean"), "ok"]);
    if (w.merged) chips.push([t("worktrees.merged"), "ok"]);
    if (w.locked) chips.push([t("worktrees.locked"), "warn"]);
    return chips.map(([label, tone]) => (
      <Chip key={label} tone={tone}>
        {label}
      </Chip>
    ));
  };

  return (
    <section className="card p-5" aria-labelledby="worktrees-title">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <GitBranch className="h-4 w-4 text-accent" aria-hidden />
        <h2 id="worktrees-title" className="text-sm font-semibold text-gray-200">
          {t("worktrees.title")}
        </h2>
        <span className="ml-auto text-xs text-gray-500">{t("worktrees.hint")}</span>
      </div>
      {err && (
        <p role="alert" className="mb-2 text-sm text-red-300">
          {err}
        </p>
      )}
      <div className="space-y-4">
        {shown.map((r) => (
          <div key={r.repo} className="overflow-x-auto">
            <p className="mb-1 font-mono text-xs text-gray-400">{r.repo}</p>
            <table className="w-full text-left text-xs">
              <thead className="uppercase tracking-wider text-gray-500">
                <tr>
                  {["path", "branch", "aheadBehind", "status", "age", "run", "actions"].map((c) => (
                    <th key={c} scope="col" className="px-2 py-1.5 font-medium">
                      {t(`worktrees.col.${c}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-border text-gray-300">
                {r.worktrees.map((w) => (
                  <tr key={w.path}>
                    <td className="break-all px-2 py-1.5 font-mono">{w.path}</td>
                    <td className="px-2 py-1.5 font-mono">
                      {w.branch ?? (w.detached ? t("worktrees.detached") : "-")}
                    </td>
                    <td
                      className="px-2 py-1.5 tabular-nums"
                      title={w.base ? t("worktrees.against", { base: w.base }) : undefined}
                    >
                      {w.ahead == null ? "-" : `+${w.ahead} / -${w.behind}`}
                    </td>
                    <td className="px-2 py-1.5">
                      <div className="flex flex-wrap gap-1">{status(w)}</div>
                    </td>
                    <td className="px-2 py-1.5 text-gray-500">
                      {w.created_at ? timeAgo(w.created_at) : "-"}
                    </td>
                    <td className="px-2 py-1.5">
                      {w.run ? (
                        <Link
                          to={`/flows/${encodeURIComponent(w.run.id)}`}
                          className={`font-mono text-accent hover:underline ${FOCUS}`}
                        >
                          {w.run.flow}
                        </Link>
                      ) : (
                        "-"
                      )}
                    </td>
                    <td className="px-2 py-1.5">
                      {w.removable && (
                        <button
                          type="button"
                          disabled={busy}
                          aria-label={t("worktrees.removeLabel", { path: w.path })}
                          onClick={() => setTarget(w)}
                          className={SMALL}
                        >
                          {t("worktrees.remove")}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </div>
      <ConfirmModal
        open={!!target}
        title={t("worktrees.confirmTitle")}
        message={
          target
            ? t("worktrees.confirmMessage", { path: target.path, branch: target.branch }) +
              (target.ignored ? ` ${t("worktrees.confirmIgnored", { n: target.ignored })}` : "")
            : ""
        }
        confirmLabel={t("worktrees.confirm")}
        cancelLabel={t("worktrees.cancel")}
        destructive
        busy={busy}
        onConfirm={() => void remove()}
        onCancel={() => setTarget(null)}
      />
    </section>
  );
}
