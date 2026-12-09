/**
 * @file flowReplay.test.ts
 * @description Flow run replay (the run as it stood at a moment) and two-run comparison per step.
 * @author Caglar Ulkuderner
 */

import { describe, it, expect } from "vitest";
import type { FlowRun, FlowStepRow } from "../cockpit";
import { compareRuns, replayBounds, runAt } from "../flowReplay";

const T = (min: number) => new Date(Date.UTC(2026, 11, 1, 10, min)).toISOString();
const ms = (min: number) => Date.parse(T(min));
let nextId = 1;
const row = (o: Partial<FlowStepRow>): FlowStepRow => ({
  id: nextId++,
  run_id: "r",
  step: "uygula",
  round: 1,
  status: "done",
  exit_code: 0,
  session_id: null,
  log_path: null,
  note: null,
  cost_usd: 0,
  started_at: null,
  ended_at: null,
  ...o,
});
const run = (o: Partial<FlowRun>): FlowRun => ({
  id: "a",
  repo: "/p",
  cwd: "/p",
  task: null,
  status: "done",
  current_step: null,
  cost_usd: 0,
  cost_cap_usd: null,
  started_at: T(0),
  ended_at: T(10),
  flow: {
    ad: "ozellik",
    adimlar: [
      { id: "uygula", tur: "agent" },
      { id: "onay", tur: "gate" },
      { id: "incele", tur: "agent", basarisizsa: "uygula" },
    ],
  },
  steps: [],
  ...o,
});

const a = run({
  steps: [
    row({ step: "uygula", round: 1, started_at: T(0), ended_at: T(3), cost_usd: 1 }),
    row({ step: "onay", round: 1, status: "done", started_at: T(3), ended_at: T(4) }),
    row({
      step: "incele",
      round: 1,
      status: "failed",
      started_at: T(4),
      ended_at: T(6),
      cost_usd: 0.5,
    }),
    row({ step: "uygula", round: 2, started_at: T(6), ended_at: T(10), cost_usd: 2 }),
  ],
  cost_usd: 3.5,
});

describe("runAt", () => {
  it("keeps only steps started by then and shows open ones as running", () => {
    const at = runAt(a, ms(5));
    expect(at.steps.map((s) => [s.step, s.round, s.status])).toEqual([
      ["uygula", 1, "done"],
      ["onay", 1, "done"],
      ["incele", 1, "running"],
    ]);
  });
  it("shows an open gate step as gate", () => {
    expect(runAt(a, ms(3) + 30e3).steps.slice(-1)[0]?.status).toBe("gate");
  });
  it("at the end equals the final steps", () => {
    expect(runAt(a, ms(10)).steps).toEqual(a.steps);
    expect(runAt(a, ms(0) - 1).steps).toEqual([]);
  });
});

describe("replayBounds", () => {
  it("spans the run start to its end, or the last step end", () => {
    expect(replayBounds(a)).toEqual({ start: ms(0), end: ms(10) });
    expect(replayBounds({ ...a, ended_at: null })).toEqual({ start: ms(0), end: ms(10) });
  });
});

describe("compareRuns", () => {
  const b = run({
    id: "b",
    started_at: T(20),
    ended_at: T(25),
    cost_usd: 1.25,
    headroom_saved_usd: 0.4,
    steps: [
      row({ step: "uygula", round: 1, started_at: T(20), ended_at: T(22), cost_usd: 1 }),
      row({ step: "onay", round: 1, started_at: T(22), ended_at: T(23) }),
      row({ step: "incele", round: 1, started_at: T(23), ended_at: T(25), cost_usd: 0.25 }),
    ],
  });

  it("sums duration and cost per step across rounds and reports the last outcome", () => {
    const c = compareRuns(a, b);
    expect(c.steps.map((s) => s.step)).toEqual(["uygula", "onay", "incele"]);
    const uygula = c.steps[0]!;
    expect(uygula.a).toEqual({ duration: 7 * 60e3, cost: 3, rounds: 2, outcome: "done" });
    expect(uygula.b).toEqual({ duration: 2 * 60e3, cost: 1, rounds: 1, outcome: "done" });
    expect(uygula.dDuration).toBe(-5 * 60e3);
    expect(uygula.dCost).toBe(-2);
    expect(c.steps[2]!.a?.outcome).toBe("failed");
    expect(c.steps[2]!.b?.outcome).toBe("done");
  });

  it("totals the runs and their deltas", () => {
    const c = compareRuns(a, b);
    expect(c.total.a).toEqual({ duration: 10 * 60e3, cost: 3.5, saved: null, outcome: "done" });
    expect(c.total.b).toEqual({ duration: 5 * 60e3, cost: 1.25, saved: 0.4, outcome: "done" });
    expect(c.total.dDuration).toBe(-5 * 60e3);
    expect(c.total.dCost).toBe(-2.25);
  });

  it("leaves a step one run never reached empty with no delta", () => {
    const c = compareRuns(a, { ...b, steps: b.steps.slice(0, 1) });
    expect(c.steps[2]!.b).toBeNull();
    expect(c.steps[2]!.dDuration).toBeNull();
    expect(c.steps[2]!.dCost).toBeNull();
  });
});
