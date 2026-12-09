/**
 * @file ToolLatency.tsx
 * @description Tool latency sparklines (PreToolUse -> PostToolUse): per tool last, p95, min, max
 * and a sparkline of recent samples. The list is shared by the session Lanes tab and the
 * Analytics "Gecikme" tab; the panel adds the time window picker for the cross-session view.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { applyScope, request } from "../lib/api";
import { formatMs } from "../lib/format";

/** One tool's latency stats in ms, as returned by the server. */
export interface ToolLatencyRow {
  tool: string;
  count: number;
  last: number;
  min: number;
  max: number;
  p95: number;
  samples: number[];
}

/** Latency in a compact unit: ms under a second, one decimal under a minute. */
export const fmtLatency = (ms: number) =>
  ms < 1000 ? `${Math.round(ms)}ms` : ms < 60000 ? `${(ms / 1000).toFixed(1)}s` : formatMs(ms);

/** Inline SVG sparkline of samples, scaled to the row's own max. */
function Sparkline({ samples }: { samples: number[] }) {
  const w = 120;
  const h = 24;
  const max = Math.max(1, ...samples);
  const step = samples.length > 1 ? w / (samples.length - 1) : 0;
  const pts = samples
    .map((v, i) => `${(i * step).toFixed(1)},${(h - 2 - (v / max) * (h - 4)).toFixed(1)}`)
    .join(" ");
  return (
    <svg width={w} height={h} className="text-violet-400" aria-hidden="true">
      <polyline points={pts} fill="none" stroke="currentColor" strokeWidth={1.5} />
    </svg>
  );
}

/** Table of tools with their latency stats and a sparkline each. */
export function ToolLatencyList({ tools }: { tools: ToolLatencyRow[] }) {
  const { t } = useTranslation("analytics");
  if (tools.length === 0) return <p className="text-sm text-gray-500">{t("latency.empty")}</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead>
          <tr className="text-gray-500 text-left">
            <th className="py-1.5 pr-3 font-medium">{t("latency.tool")}</th>
            <th className="py-1.5 pr-3 font-medium">{t("latency.trend")}</th>
            <th className="py-1.5 pr-3 font-medium text-right">{t("latency.last")}</th>
            <th className="py-1.5 pr-3 font-medium text-right">p95</th>
            <th className="py-1.5 pr-3 font-medium text-right">{t("latency.min")}</th>
            <th className="py-1.5 pr-3 font-medium text-right">{t("latency.max")}</th>
            <th className="py-1.5 font-medium text-right">{t("latency.count")}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-surface-4">
          {tools.map((r) => (
            <tr key={r.tool} className="text-gray-300 tabular-nums">
              <td className="py-1.5 pr-3 font-mono truncate max-w-[220px]" title={r.tool}>
                {r.tool}
              </td>
              <td className="py-1.5 pr-3">
                <Sparkline samples={r.samples} />
              </td>
              <td className="py-1.5 pr-3 text-right">{fmtLatency(r.last)}</td>
              <td className="py-1.5 pr-3 text-right">{fmtLatency(r.p95)}</td>
              <td className="py-1.5 pr-3 text-right">{fmtLatency(r.min)}</td>
              <td className="py-1.5 pr-3 text-right">{fmtLatency(r.max)}</td>
              <td className="py-1.5 text-right text-gray-500">{r.count}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const WINDOWS = [1, 24, 168] as const;

/** Analytics tab: cross-session tool latency over a chosen window. */
export function ToolLatencyPanel() {
  const { t } = useTranslation("analytics");
  const [hours, setHours] = useState<number>(24);
  const [tools, setTools] = useState<ToolLatencyRow[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    setFailed(false);
    const qs = applyScope(new URLSearchParams({ hours: String(hours) }));
    request<{ hours: number; tools: ToolLatencyRow[] }>(`/analytics/tool-latency?${qs}`)
      .then((r) => live && setTools(r.tools))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [hours]);

  return (
    <div className="card p-5 space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h3 className="text-sm font-semibold text-gray-200">{t("latency.title")}</h3>
          <p className="text-xs text-gray-500">{t("latency.desc")}</p>
        </div>
        <div className="flex gap-1 bg-surface-2 rounded-lg p-1">
          {WINDOWS.map((h) => (
            <button
              key={h}
              onClick={() => setHours(h)}
              className={`px-3 py-1 text-xs rounded-md ${hours === h ? "bg-surface-4 text-gray-200" : "text-gray-500"}`}
            >
              {t(`latency.window.${h}`)}
            </button>
          ))}
        </div>
      </div>
      {failed ? (
        <p className="text-sm text-red-400">{t("latency.failed")}</p>
      ) : tools === null ? (
        <p className="text-sm text-gray-500">{t("latency.loading")}</p>
      ) : (
        <ToolLatencyList tools={tools} />
      )}
    </div>
  );
}
