/**
 * @file AgentLanes.tsx
 * @description Session "Şeritler" tab: one lane per agent and subagent on a real time axis, with
 * error/warning markers, a parallelism strip, idle gaps, zoom/pan, a detail panel for the clicked
 * lane, and the session's tool latency sparklines. Data comes from GET /api/sessions/:id/lanes.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { ChevronLeft, ChevronRight, RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import { applyScope, request } from "../lib/api";
import { formatMs } from "../lib/format";
import { laneColor } from "./workflows/ConcurrencyTimeline";
import { ToolLatencyList, type ToolLatencyRow } from "./ToolLatency";

interface Marker {
  t: number;
  kind: "error" | "warn";
  type: string;
  summary: string | null;
  id: number;
}
interface Lane {
  id: string;
  name: string;
  type: "main" | "subagent";
  subagentType: string | null;
  parentId: string | null;
  status: string;
  depth: number;
  start: number;
  end: number;
  open: boolean;
  events: number;
  markers: Marker[];
}
interface LanesData {
  start: number | null;
  end: number | null;
  lanes: Lane[];
  parallelism: { t: number; n: number }[];
  maxParallel: number;
  idleGaps: { start: number; end: number; ms: number }[];
  latency: ToolLatencyRow[];
}

const MIN_SPAN = 1000;
const ROW_H = 28;

/** Props for {@link AgentLanes}. */
export interface AgentLanesProps {
  sessionId: string;
  /** Changing value refetches (e.g. the session's event total on live updates). */
  refreshKey?: number;
}

export function AgentLanes({ sessionId, refreshKey }: AgentLanesProps) {
  const { t } = useTranslation("sessions");
  const [data, setData] = useState<LanesData | null>(null);
  const [failed, setFailed] = useState(false);
  const [view, setView] = useState<{ from: number; span: number } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; from: number } | null>(null);

  useEffect(() => {
    let live = true;
    const qs = applyScope(new URLSearchParams()).toString();
    request<LanesData>(`/sessions/${encodeURIComponent(sessionId)}/lanes${qs ? `?${qs}` : ""}`)
      .then((r) => {
        if (!live) return;
        setData(r);
        setFailed(false);
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [sessionId, refreshKey]);

  if (failed) return <p className="text-sm text-red-400">{t("lanes.failed")}</p>;
  if (!data) return <p className="text-sm text-gray-500">{t("lanes.loading")}</p>;
  if (data.lanes.length === 0 || data.start === null || data.end === null)
    return <p className="text-sm text-gray-500">{t("lanes.empty")}</p>;

  const fullFrom = data.start;
  const fullSpan = Math.max(MIN_SPAN, data.end - data.start);
  const v = view ?? { from: fullFrom, span: fullSpan };
  const to = v.from + v.span;
  /** Keep the window inside the session. */
  const clamp = (from: number, span: number) => {
    const s = Math.min(fullSpan, Math.max(MIN_SPAN, span));
    return { from: Math.min(fullFrom + fullSpan - s, Math.max(fullFrom, from)), span: s };
  };
  const zoom = (f: number) => {
    const center = v.from + v.span / 2;
    const span = v.span * f;
    setView(clamp(center - span / 2, span));
  };
  const pan = (frac: number) => setView(clamp(v.from + v.span * frac, v.span));
  const pct = (time: number) => ((time - v.from) / v.span) * 100;
  const rel = (time: number) => `+${formatMs(time - fullFrom)}`;

  const onPointerDown = (e: ReactPointerEvent) => {
    drag.current = { x: e.clientX, from: v.from };
  };
  const onPointerMove = (e: ReactPointerEvent) => {
    const w = trackRef.current?.clientWidth;
    if (!drag.current || !w) return;
    setView(clamp(drag.current.from - ((e.clientX - drag.current.x) / w) * v.span, v.span));
  };
  const endDrag = () => {
    drag.current = null;
  };

  let subIdx = 0;
  const colors = new Map(
    data.lanes.map((l) => [
      l.id,
      l.status === "error"
        ? "#ef4444"
        : l.type === "main"
          ? laneColor("Main Agent", 0)
          : laneColor(l.name, subIdx++),
    ])
  );

  // Parallelism step path in a 1000 x 32 box.
  const H = 32;
  const yOf = (n: number) => H - (n / Math.max(1, data.maxParallel)) * (H - 2);
  const xOf = (time: number) => Math.min(1000, Math.max(0, pct(time) * 10));
  let path = "";
  let prevY = H;
  for (const p of data.parallelism) {
    const x = xOf(p.t).toFixed(1);
    path += path ? ` L${x},${prevY.toFixed(1)}` : `M${x},${H}`;
    prevY = yOf(p.n);
    path += ` L${x},${prevY.toFixed(1)}`;
  }

  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => v.from + v.span * f);
  const sel = data.lanes.find((l) => l.id === selected) ?? null;
  const btn =
    "p-1.5 rounded-md text-gray-400 hover:text-gray-200 hover:bg-surface-4 transition-colors";

  return (
    <div className="space-y-4">
      <div className="card p-4 space-y-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-4 text-xs text-gray-400">
            <span>{t("lanes.maxParallel", { n: data.maxParallel })}</span>
            <span>{t("lanes.idleGaps", { count: data.idleGaps.length })}</span>
            <span className="flex items-center gap-1">
              <span className="inline-block w-2 h-2 rounded-full bg-red-500" />
              {t("lanes.error")}
            </span>
            <span className="flex items-center gap-1">
              <span className="inline-block w-2 h-2 rounded-full bg-amber-400" />
              {t("lanes.warn")}
            </span>
          </div>
          <div className="flex items-center gap-1">
            <button
              className={btn}
              aria-label={t("lanes.panLeft")}
              title={t("lanes.panLeft")}
              onClick={() => pan(-0.25)}
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              className={btn}
              aria-label={t("lanes.zoomOut")}
              title={t("lanes.zoomOut")}
              onClick={() => zoom(2)}
            >
              <ZoomOut className="w-4 h-4" />
            </button>
            <button
              className={btn}
              aria-label={t("lanes.zoomIn")}
              title={t("lanes.zoomIn")}
              onClick={() => zoom(0.5)}
            >
              <ZoomIn className="w-4 h-4" />
            </button>
            <button
              className={btn}
              aria-label={t("lanes.panRight")}
              title={t("lanes.panRight")}
              onClick={() => pan(0.25)}
            >
              <ChevronRight className="w-4 h-4" />
            </button>
            <button
              className={btn}
              aria-label={t("lanes.reset")}
              title={t("lanes.reset")}
              onClick={() => setView(null)}
            >
              <RotateCcw className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex gap-3" data-testid="lanes-chart" data-from={v.from} data-span={v.span}>
          {/* Labels */}
          <div className="flex-shrink-0 w-[180px]">
            <div className="h-8 text-[10px] text-gray-600 uppercase tracking-wider flex items-end pb-1">
              {t("lanes.parallel")}
            </div>
            {data.lanes.map((l) => (
              <button
                key={l.id}
                onClick={() => setSelected(l.id === selected ? null : l.id)}
                className={`w-full text-left text-xs truncate flex items-center gap-1.5 ${l.id === selected ? "text-violet-300" : "text-gray-400 hover:text-gray-200"}`}
                style={{ height: ROW_H, paddingLeft: l.depth * 12 }}
                title={l.name}
              >
                <span
                  className="inline-block w-2 h-2 rounded-full flex-shrink-0"
                  style={{ background: colors.get(l.id) }}
                />
                <span className="truncate">{l.name}</span>
              </button>
            ))}
            <div className="h-5" />
          </div>

          {/* Tracks */}
          <div
            ref={trackRef}
            className="relative flex-1 min-w-0 overflow-hidden cursor-grab active:cursor-grabbing select-none"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerLeave={endDrag}
          >
            <svg viewBox={`0 0 1000 ${H}`} preserveAspectRatio="none" className="w-full h-8 block">
              <path
                d={`${path} L1000,${prevY.toFixed(1)}`}
                fill="none"
                stroke="#a78bfa"
                strokeWidth={1.5}
                vectorEffect="non-scaling-stroke"
              />
            </svg>
            {data.idleGaps
              .filter((g) => g.end > v.from && g.start < to)
              .map((g) => (
                <div
                  key={g.start}
                  data-testid="idle-gap"
                  className="absolute top-8 bg-surface-4/60 border-x border-dashed border-gray-600/40"
                  style={{
                    left: `${Math.max(0, pct(g.start))}%`,
                    width: `${Math.min(100, pct(g.end)) - Math.max(0, pct(g.start))}%`,
                    height: data.lanes.length * ROW_H,
                  }}
                  title={t("lanes.idleFor", { d: formatMs(g.ms) })}
                />
              ))}
            {data.lanes.map((l) => {
              const a = Math.max(l.start, v.from);
              const b = Math.min(l.end, to);
              return (
                <div
                  key={l.id}
                  className="relative"
                  style={{ height: ROW_H }}
                  onClick={() => setSelected(l.id)}
                >
                  {b >= a && (
                    <div
                      className={`absolute top-1.5 bottom-1.5 rounded ${l.id === selected ? "ring-1 ring-violet-300" : ""}`}
                      style={{
                        left: `${pct(a)}%`,
                        width: `${pct(b) - pct(a)}%`,
                        minWidth: 2,
                        background: colors.get(l.id),
                        opacity: l.open ? 0.55 : 0.8,
                      }}
                    />
                  )}
                  {l.markers
                    .filter((m) => m.t >= v.from && m.t <= to)
                    .map((m) => (
                      <span
                        key={m.id}
                        role="img"
                        aria-label={`${t(`lanes.${m.kind}`)}: ${m.type}`}
                        title={`${m.type}${m.summary ? `: ${m.summary}` : ""} (${rel(m.t)})`}
                        className={`absolute top-0.5 bottom-0.5 w-1 -ml-0.5 rounded-sm ${m.kind === "error" ? "bg-red-500" : "bg-amber-400"}`}
                        style={{ left: `${pct(m.t)}%` }}
                      />
                    ))}
                </div>
              );
            })}
            <div className="relative h-5 text-[10px] text-gray-600 tabular-nums">
              {ticks.map((tk, i) => (
                <span
                  key={i}
                  className="absolute top-1"
                  style={{
                    left: `${i * 25}%`,
                    transform:
                      i === 0 ? undefined : i === 4 ? "translateX(-100%)" : "translateX(-50%)",
                  }}
                >
                  {rel(tk)}
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>

      {sel && (
        <div className="card p-4 space-y-3" data-testid="lane-detail">
          <div className="flex items-center gap-2">
            <span
              className="inline-block w-2.5 h-2.5 rounded-full"
              style={{ background: colors.get(sel.id) }}
            />
            <h3 className="text-sm font-semibold text-gray-200">{sel.name}</h3>
          </div>
          <dl className="grid grid-cols-2 md:grid-cols-6 gap-3 text-xs">
            {(
              [
                [t("lanes.kind"), sel.type === "main" ? t("lanes.main") : t("lanes.subagent")],
                [t("lanes.subagentType"), sel.subagentType ?? "-"],
                [t("lanes.status"), sel.status],
                [t("lanes.start"), rel(sel.start)],
                [t("lanes.duration"), formatMs(sel.end - sel.start)],
                [t("lanes.events"), String(sel.events)],
              ] as const
            ).map(([k, val]) => (
              <div key={k}>
                <dt className="text-gray-500">{k}</dt>
                <dd className="text-gray-200 tabular-nums">{val}</dd>
              </div>
            ))}
          </dl>
          {sel.markers.length > 0 ? (
            <ul className="space-y-1 text-xs">
              {sel.markers.map((m) => (
                <li key={m.id} className="flex items-baseline gap-2">
                  <span
                    className={`inline-block w-2 h-2 rounded-full ${m.kind === "error" ? "bg-red-500" : "bg-amber-400"}`}
                  />
                  <span className="text-gray-500 tabular-nums">{rel(m.t)}</span>
                  <span className="text-gray-300 font-mono">{m.type}</span>
                  {m.summary && <span className="text-gray-400 truncate">{m.summary}</span>}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-gray-500">{t("lanes.noMarkers")}</p>
          )}
        </div>
      )}

      <div className="card p-4 space-y-2">
        <h3 className="text-sm font-semibold text-gray-200">{t("lanes.latency")}</h3>
        <ToolLatencyList tools={data.latency} />
      </div>
    </div>
  );
}
