/**
 * @file AttentionQueue.tsx
 * @description Cross-session "waiting on you" queue (Dashboard card) and its sidebar counter.
 * Reads GET /api/agents/attention, which reuses the awaiting_input_since/awaiting_reason flag
 * behind the yellow "Waiting" overlay, plus recently failed agents.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { useEffect, useState } from "react";
import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import { BellRing } from "lucide-react";
import { applyScope, request } from "../lib/api";
import { subscribeScope } from "../lib/dataScope";
import { eventBus } from "../lib/eventBus";
import { timeAgo } from "../lib/format";
import { AWAITING_REASON_CONFIG, normalizeAwaitingReason } from "../lib/types";

interface AttentionItem {
  id: string;
  session_id: string;
  session_name: string | null;
  name: string;
  type: string;
  kind: "awaiting" | "error";
  reason: string | null;
  since: string;
}
interface AttentionResponse {
  hours: number;
  count: number;
  items: AttentionItem[];
}

// One fetch shared by every mounted reader (sidebar counter and Dashboard card).
let shared: AttentionResponse | null = null;
const readers = new Set<(d: AttentionResponse | null) => void>();
let stopShared: (() => void) | null = null;

/** Poll every 30 s, refetch (debounced) on agent/session socket messages and on scope change. */
function startShared(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let seq = 0;
  const load = () => {
    const mine = ++seq;
    const qs = applyScope(new URLSearchParams()).toString();
    request<AttentionResponse>(`/agents/attention${qs ? `?${qs}` : ""}`)
      .then((d) => {
        if (mine !== seq) return; // a newer request (e.g. after a scope change) wins
        shared = d;
        readers.forEach((r) => r(d));
      })
      .catch(() => {});
  };
  load();
  const poll = setInterval(load, 30000);
  const offBus = eventBus.subscribe((msg) => {
    if (!/^(agent|session)_/.test(msg.type)) return;
    clearTimeout(timer);
    timer = setTimeout(load, 1500);
  });
  const offScope = subscribeScope(load);
  return () => {
    seq++;
    clearTimeout(timer);
    clearInterval(poll);
    offBus();
    offScope();
  };
}

function useAttention(): AttentionResponse | null {
  const [data, setData] = useState<AttentionResponse | null>(shared);
  useEffect(() => {
    readers.add(setData);
    if (!stopShared) stopShared = startShared();
    return () => {
      readers.delete(setData);
      if (readers.size === 0) {
        stopShared?.();
        stopShared = null;
        shared = null;
      }
    };
  }, []);
  return data;
}

/** Sidebar counter; renders nothing at zero. */
export function AttentionCount({ collapsed = false }: { collapsed?: boolean }) {
  const { t } = useTranslation("cockpit");
  const data = useAttention();
  if (!data || data.count === 0) return null;
  return (
    <span
      title={t("attention.title")}
      aria-label={t("attention.countLabel", { count: data.count })}
      className={`rounded-full bg-amber-500/20 px-1.5 text-[10px] font-semibold leading-4 text-amber-300 tabular-nums ${
        collapsed ? "absolute right-1 top-1" : "ml-auto"
      }`}
    >
      {data.count}
    </span>
  );
}

/** Dashboard card listing every agent that needs the user, newest first. */
export function AttentionQueue() {
  const { t } = useTranslation("cockpit");
  const data = useAttention();
  if (!data || data.items.length === 0) return null;
  return (
    <section className="card p-5" aria-labelledby="attention-title">
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <BellRing className="w-4 h-4 text-amber-400" aria-hidden />
        <h2 id="attention-title" className="text-sm font-semibold text-gray-200">
          {t("attention.title")}
        </h2>
        <span className="ml-auto text-xs text-gray-500">
          {t("attention.summary", { count: data.count, hours: data.hours })}
        </span>
      </div>
      <ul className="divide-y divide-border">
        {data.items.map((it) => {
          const reason = normalizeAwaitingReason(it.reason);
          const urgent = it.kind === "error" || (reason && AWAITING_REASON_CONFIG[reason].urgent);
          const label =
            it.kind === "error"
              ? t("attention.error")
              : reason
                ? t(AWAITING_REASON_CONFIG[reason].labelKey)
                : t("attention.waiting");
          return (
            <li key={it.id}>
              <Link
                to={`/sessions/${encodeURIComponent(it.session_id)}`}
                className="flex items-center gap-3 py-2 text-xs hover:bg-surface-3 rounded-md px-2 -mx-2"
              >
                <span
                  className={`flex-none rounded px-1.5 py-0.5 font-medium ${
                    it.kind === "error"
                      ? "bg-red-500/15 text-red-300"
                      : urgent
                        ? "bg-amber-500/15 text-amber-300"
                        : "bg-surface-3 text-gray-300"
                  }`}
                >
                  {label}
                </span>
                <span className="min-w-0 truncate font-medium text-gray-200">{it.name}</span>
                <span className="min-w-0 truncate text-gray-500">
                  {it.session_name || it.session_id}
                </span>
                <span className="ml-auto flex-none text-gray-500 tabular-nums">
                  {timeAgo(it.since)}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
