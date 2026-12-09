/**
 * @file RunCompare.tsx
 * @description Side-by-side comparison of this flow run with another finished run of the same flow in the same repo: per step duration, cost and outcome, and the difference (other minus this).
 * @author Caglar Ulkuderner
 */

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { cockpit, type FlowRun, type FlowRunSummary } from "../../lib/cockpit";
import { compareRuns } from "../../lib/flowReplay";
import { FlowStatusChip, type ChipStatus } from "./FlowStatusChip";
import { clock, usd } from "./format";

const LIVE = new Set(["running", "gate"]);
const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent";
const signed = (n: number, fmt: (x: number) => string) =>
  n === 0 ? fmt(0) : `${n < 0 ? "-" : "+"}${fmt(Math.abs(n))}`;
// Lower is better for both duration and cost.
const tone = (n: number | null) =>
  !n ? "text-gray-400" : n < 0 ? "text-emerald-300" : "text-red-300";

export function RunCompare({ run }: { run: FlowRun }) {
  const { t, i18n } = useTranslation("cockpit");
  const [others, setOthers] = useState<FlowRunSummary[]>([]);
  const [other, setOther] = useState<FlowRun | null>(null);
  const [picked, setPicked] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const flowName = run.flow.ad;

  useEffect(() => {
    let alive = true;
    cockpit
      .flows({ repo: run.repo })
      .then(
        (r) =>
          alive &&
          setOthers(
            r.runs.filter((x) => x.flow === flowName && x.id !== run.id && !LIVE.has(x.status))
          )
      )
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [run.repo, run.id, flowName]);

  if (!others.length) return null;

  const pick = (id: string) => {
    setPicked(id);
    setOther(null);
    setErr(null);
    if (id)
      cockpit
        .flow(id)
        .then((r) => setOther(r.run))
        .catch((e: Error) => setErr(t("flows.loadFailed", { message: e.message })));
  };
  const c = other && compareRuns(run, other);
  const dur = (n: number | null | undefined) => (n == null ? "-" : clock(n));
  const cost = (n: number | null | undefined) => (n == null ? "-" : usd(n));
  const chip = (s: string | undefined) =>
    s ? <FlowStatusChip status={s as ChipStatus} /> : <span className="text-gray-500">-</span>;
  const delta = (n: number | null, fmt: (x: number) => string) => (
    <td className={`px-3 py-2 tabular-nums ${tone(n)}`}>{n == null ? "-" : signed(n, fmt)}</td>
  );
  const cols = ["step", "durThis", "durOther", "durDelta", "costThis", "costOther", "costDelta"];

  return (
    <section className="card space-y-3 p-4" aria-labelledby="compare-title">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="compare-title" className="text-sm font-semibold text-gray-200">
          {t("flows.compare.title")}
        </h2>
        <select
          value={picked}
          onChange={(e) => pick(e.target.value)}
          aria-label={t("flows.compare.pick")}
          className={`ml-auto rounded-lg bg-surface-4 px-2 py-1.5 text-sm text-gray-200 ${FOCUS}`}
        >
          <option value="">{t("flows.compare.choose")}</option>
          {others.map((o) => (
            <option key={o.id} value={o.id}>
              {`${new Date(o.started_at).toLocaleString(i18n.language)} · ${t(`flows.status.${o.status}`)}`}
            </option>
          ))}
        </select>
      </div>
      {err && (
        <p role="alert" className="text-sm text-red-300">
          {err}
        </p>
      )}
      {c && (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm" aria-label={t("flows.compare.table")}>
            <thead className="text-xs uppercase tracking-wider text-gray-500">
              <tr>
                {cols.map((k) => (
                  <th key={k} scope="col" className="px-3 py-2 font-medium">
                    {t(`flows.compare.col.${k}`)}
                  </th>
                ))}
                <th scope="col" className="px-3 py-2 font-medium">
                  {t("flows.compare.col.outcome")}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border text-gray-300">
              {c.steps.map((s) => (
                <tr key={s.step}>
                  <td className="px-3 py-2 font-mono text-gray-100">{s.step}</td>
                  <td className="px-3 py-2 tabular-nums">{dur(s.a?.duration)}</td>
                  <td className="px-3 py-2 tabular-nums">{dur(s.b?.duration)}</td>
                  {delta(s.dDuration, clock)}
                  <td className="px-3 py-2 tabular-nums">{cost(s.a?.cost)}</td>
                  <td className="px-3 py-2 tabular-nums">{cost(s.b?.cost)}</td>
                  {delta(s.dCost, usd)}
                  <td className="px-3 py-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {chip(s.a?.outcome)}
                      <span aria-hidden>/</span>
                      {chip(s.b?.outcome)}
                    </div>
                  </td>
                </tr>
              ))}
              <tr className="font-medium">
                <td className="px-3 py-2 text-gray-100">{t("flows.compare.total")}</td>
                <td className="px-3 py-2 tabular-nums">{dur(c.total.a.duration)}</td>
                <td className="px-3 py-2 tabular-nums">{dur(c.total.b.duration)}</td>
                {delta(c.total.dDuration, clock)}
                <td className="px-3 py-2 tabular-nums">{cost(c.total.a.cost)}</td>
                <td className="px-3 py-2 tabular-nums">{cost(c.total.b.cost)}</td>
                {delta(c.total.dCost, usd)}
                <td className="px-3 py-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {chip(c.total.a.outcome)}
                    <span aria-hidden>/</span>
                    {chip(c.total.b.outcome)}
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
          {(c.total.a.saved != null || c.total.b.saved != null) && (
            <p className="mt-2 text-xs text-gray-500">
              {t("flows.compare.saved", { a: cost(c.total.a.saved), b: cost(c.total.b.saved) })}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
