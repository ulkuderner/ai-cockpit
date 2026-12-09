/**
 * @file RunReplay.tsx
 * @description Replay of a finished flow run: a time scrubber over the run and the step strip as it stood at that moment (which steps were running, done or failed).
 * @author Caglar Ulkuderner
 */

import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { FlowRun } from "../../lib/cockpit";
import { replayBounds, runAt } from "../../lib/flowReplay";
import { StepStrip } from "./StepStrip";
import { clock } from "./format";

export function RunReplay({ run }: { run: FlowRun }) {
  const { t } = useTranslation("cockpit");
  const { start, end } = replayBounds(run);
  // Whole seconds, so the 1 s slider step can reach the very end.
  const span = Math.max(0, Math.ceil((end - start) / 1000) * 1000);
  const [pos, setPos] = useState(span);
  const label = `+${clock(pos)} / ${clock(span)}`;

  return (
    <section className="card space-y-3 p-4" aria-labelledby="replay-title">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="replay-title" className="text-sm font-semibold text-gray-200">
          {t("flows.replay.title")}
        </h2>
        <span className="ml-auto font-mono text-xs tabular-nums text-gray-400">{label}</span>
      </div>
      <input
        type="range"
        min={0}
        max={span}
        step={1000}
        value={pos}
        onChange={(e) => setPos(Number(e.target.value))}
        aria-label={t("flows.replay.scrub")}
        aria-valuetext={label}
        className="w-full accent-accent"
      />
      <StepStrip run={runAt(run, start + pos)} />
    </section>
  );
}
