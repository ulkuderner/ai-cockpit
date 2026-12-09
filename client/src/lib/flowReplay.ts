/**
 * @file flowReplay.ts
 * @description Pure helpers for the flow run page: the run as it stood at a moment (replay scrubber)
 * and a step-by-step comparison of two runs of the same flow (duration, cost, outcome, deltas).
 * @author Caglar Ulkuderner
 */

import type { FlowRun, FlowStepRow } from "./cockpit";

const at = (iso: string | null) => (iso ? Date.parse(iso) : NaN);

/** First and last moment of a run: its start, and its end (or the last step end while it has none). */
export function replayBounds(run: FlowRun): { start: number; end: number } {
  const start = at(run.started_at);
  const ends = run.steps.map((s) => at(s.ended_at ?? s.started_at)).filter(Number.isFinite);
  const end = run.ended_at ? at(run.ended_at) : Math.max(start, ...ends);
  return { start, end };
}

/** The run at time `t` (ms): steps started by then; one still open at `t` shows as running (gate for a gate). */
export function runAt(run: FlowRun, t: number): FlowRun {
  const agents = new Set(run.flow.adimlar.filter((d) => d.tur !== "gate").map((d) => d.id));
  const steps = run.steps
    .filter((s) => at(s.started_at) <= t)
    .map((s): FlowStepRow => {
      if (at(s.ended_at) <= t) return s;
      // Rows with no definition are the approval gate the server adds before the first step.
      return { ...s, status: agents.has(s.step) ? "running" : "gate" };
    });
  return { ...run, steps };
}

export interface StepAgg {
  duration: number;
  cost: number;
  rounds: number;
  outcome: FlowStepRow["status"];
}
export interface StepCompare {
  step: string;
  a: StepAgg | null;
  b: StepAgg | null;
  dDuration: number | null;
  dCost: number | null;
}
export interface RunTotal {
  duration: number;
  cost: number;
  saved: number | null;
  outcome: FlowRun["status"];
}

function agg(run: FlowRun, step: string): StepAgg | null {
  const rows = run.steps.filter((s) => s.step === step);
  if (!rows.length) return null;
  const duration = rows.reduce((n, s) => {
    const d = at(s.ended_at) - at(s.started_at);
    return Number.isFinite(d) ? n + d : n;
  }, 0);
  return {
    duration,
    cost: rows.reduce((n, s) => n + s.cost_usd, 0),
    rounds: Math.max(...rows.map((s) => s.round)),
    outcome: rows[rows.length - 1]!.status,
  };
}

const total = (run: FlowRun): RunTotal => {
  const { start, end } = replayBounds(run);
  return {
    duration: end - start,
    cost: run.cost_usd,
    saved: run.headroom_saved_usd ?? null,
    outcome: run.status,
  };
};

// Rounded to cents' hundredths so float sums do not print as -2.2500000000000004.
const diff = (x: number, y: number) => Math.round((y - x) * 1e4) / 1e4;

/** Per step (flow order, then any extra rows) and in total: b minus a. */
export function compareRuns(a: FlowRun, b: FlowRun) {
  const names = [
    ...new Set([
      ...a.flow.adimlar.map((d) => d.id),
      ...b.flow.adimlar.map((d) => d.id),
      ...a.steps.map((s) => s.step),
      ...b.steps.map((s) => s.step),
    ]),
  ];
  const steps: StepCompare[] = names
    .map((step) => {
      const x = agg(a, step);
      const y = agg(b, step);
      return {
        step,
        a: x,
        b: y,
        dDuration: x && y ? y.duration - x.duration : null,
        dCost: x && y ? diff(x.cost, y.cost) : null,
      };
    })
    .filter((s) => s.a || s.b);
  const ta = total(a);
  const tb = total(b);
  return {
    steps,
    total: { a: ta, b: tb, dDuration: tb.duration - ta.duration, dCost: diff(ta.cost, tb.cost) },
  };
}
