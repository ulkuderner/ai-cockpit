/**
 * @file MemoryMap.tsx
 * @description Read-only memory map: one dot per instruction/memory file agents load (CLAUDE.md,
 * CLAUDE.local.md, AGENTS.md, memory/*.md), colored by project and sized by how often the Read tool
 * read it. Clicking a dot shows path, project, read count, last read and size.
 * @author Caglar Ulkuderner
 */

import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import * as d3 from "d3";
import { Brain } from "lucide-react";
import { request } from "../lib/api";

interface MemFile {
  path: string;
  source: "global" | "project" | "memory";
  project: string;
  bytes: number;
  tokens: number;
  mtime: string;
  reads: number;
  last_read_at: string | null;
  name: string | null;
  description: string | null;
}

interface Report {
  days: number;
  truncated: boolean;
  files: MemFile[];
}

const W = 640;
const H = 360;
const base = (p: string) => p.split("/").pop() || p;

export function MemoryMap() {
  const { t, i18n } = useTranslation("cockpit");
  const [data, setData] = useState<Report | null>(null);
  const [sel, setSel] = useState<MemFile | null>(null);
  // Roving tabindex: the dot group is one tab stop, arrow keys move between dots.
  const [active, setActive] = useState(0);
  useEffect(() => {
    request<Report>("/memory-map?days=30")
      .then(setData)
      .catch(() => {});
  }, []);

  const { leaves, color, projects } = useMemo(() => {
    const files = data?.files ?? [];
    const projects = [...new Set(files.map((f) => f.project))];
    const color = d3.scaleOrdinal<string, string>(d3.schemeTableau10).domain(projects);
    type Node = { children?: Node[]; file?: MemFile };
    const root = d3
      .hierarchy<Node>({
        children: projects.map((p) => ({
          children: files.filter((f) => f.project === p).map((file) => ({ file })),
        })),
      })
      // Pack area is value, so radius grows with 1 + sqrt(reads): never-read files stay visible.
      .sum((n) => (n.file ? (1 + Math.sqrt(n.file.reads)) ** 2 : 0));
    const leaves = d3.pack<Node>().size([W, H]).padding(3)(root).leaves();
    return { leaves, color, projects };
  }, [data]);

  if (!data || data.files.length === 0) return null;
  const num = (v: number) =>
    new Intl.NumberFormat(i18n.language, { notation: "compact", maximumFractionDigits: 1 }).format(
      v
    );
  const reads = data.files.reduce((s, f) => s + f.reads, 0);
  const label = (f: MemFile) =>
    `${base(f.path)}, ${f.project}, ${t("memoryMap.readsN", { count: f.reads })}`;

  return (
    <section className="card p-5" aria-labelledby="memory-map-title">
      <div className="flex flex-wrap items-center gap-2 mb-1">
        <Brain className="w-4 h-4 text-violet-400" aria-hidden />
        <h2 id="memory-map-title" className="text-sm font-semibold text-gray-200">
          {t("memoryMap.title")}
        </h2>
        <span className="ml-auto text-xs text-gray-500">
          {t("memoryMap.summary", { files: data.files.length, reads, days: data.days })}
          {data.truncated && ` ${t("memoryMap.truncated")}`}
        </span>
      </div>
      <p className="text-xs text-gray-500 mb-3">{t("memoryMap.hint")}</p>
      <ul className="flex flex-wrap gap-x-3 gap-y-1 mb-2 text-[11px] text-gray-400">
        {projects.map((p) => (
          <li key={p} className="flex items-center gap-1">
            <span className="w-2 h-2 rounded-full" style={{ background: color(p) }} aria-hidden />
            {p}
          </li>
        ))}
      </ul>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full h-auto"
        role="group"
        aria-label={t("memoryMap.title")}
      >
        {leaves.map((n, i) => {
          const f = n.data.file!;
          const on = sel?.path === f.path;
          return (
            <circle
              key={f.path}
              cx={n.x}
              cy={n.y}
              r={n.r}
              fill={color(f.project)}
              fillOpacity={f.reads ? 0.85 : 0.35}
              stroke={on ? "#fff" : "none"}
              strokeWidth={2}
              role="button"
              tabIndex={i === Math.min(active, leaves.length - 1) ? 0 : -1}
              aria-label={label(f)}
              aria-pressed={on}
              className="cursor-pointer focus:outline-none focus-visible:stroke-amber-300 focus-visible:[stroke-width:3]"
              onFocus={() => setActive(i)}
              onClick={() => {
                setActive(i);
                setSel(f);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setSel(f);
                  return;
                }
                const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
                const next =
                  e.key === "Home"
                    ? 0
                    : e.key === "End"
                      ? leaves.length - 1
                      : step
                        ? (i + step + leaves.length) % leaves.length
                        : null;
                if (next == null) return;
                e.preventDefault();
                setActive(next);
                e.currentTarget.parentElement
                  ?.querySelectorAll<SVGCircleElement>("circle")
                  [next]?.focus();
              }}
            >
              <title>{`${f.path}\n${t("memoryMap.size", { bytes: num(f.bytes), tokens: num(f.tokens) })}`}</title>
            </circle>
          );
        })}
      </svg>
      {sel ? (
        <section
          aria-label={t("memoryMap.detail")}
          className="mt-3 text-xs text-gray-300 space-y-1"
        >
          <p className="font-mono text-gray-100 break-all">{sel.path}</p>
          {sel.name && <p className="text-gray-200">{sel.name}</p>}
          {sel.description && <p className="text-gray-400">{sel.description}</p>}
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-gray-400">
            <dt>{t("memoryMap.project")}</dt>
            <dd className="text-gray-200">
              {sel.project} ({t(`memoryMap.source.${sel.source}`)})
            </dd>
            <dt>{t("memoryMap.reads")}</dt>
            <dd className="text-gray-200 tabular-nums">{sel.reads}</dd>
            <dt>{t("memoryMap.lastRead")}</dt>
            <dd className="text-gray-200">
              {sel.last_read_at
                ? new Date(
                    sel.last_read_at.replace(" ", "T") + (sel.last_read_at.endsWith("Z") ? "" : "Z")
                  ).toLocaleString(i18n.language)
                : t("memoryMap.never")}
            </dd>
            <dt>{t("memoryMap.sizeLabel")}</dt>
            <dd className="text-gray-200 tabular-nums">
              {t("memoryMap.size", { bytes: num(sel.bytes), tokens: num(sel.tokens) })}
            </dd>
          </dl>
        </section>
      ) : (
        <p className="mt-3 text-xs text-gray-500">{t("memoryMap.pick")}</p>
      )}
    </section>
  );
}
