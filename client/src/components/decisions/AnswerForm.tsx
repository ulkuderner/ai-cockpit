/**
 * @file AnswerForm.tsx
 * @description Answer controls for a question a cockpit-started Claude run is waiting on: radios or checkboxes, a "Kendi cevabım" textarea and a Gönder button. Shared by the Kararlar pending tab and the Run page. RunQuestions loads and live-updates the open questions of one run.
 * @author Caglar Ulkuderner
 */

import { useCallback, useEffect, useId, useState, type FormEvent } from "react";
import { useAuth } from "../../lib/auth";
import { useTranslation } from "react-i18next";
import { cockpit, type DecisionOption, type RunQuestionEntry } from "../../lib/cockpit";
import { eventBus } from "../../lib/eventBus";
import type { RunQuestionPayload, WSMessage } from "../../lib/types";

const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent";

interface AnswerFormProps {
  runId: string;
  qid: string;
  index: number;
  question: string;
  options: DecisionOption[];
  multiSelect?: boolean;
  /** Called after a successful answer or a 409 (question already closed). */
  onDone: () => void;
}

export function AnswerForm({
  runId,
  qid,
  index,
  question,
  options,
  multiSelect,
  onDone,
}: AnswerFormProps) {
  const { t } = useTranslation("cockpit");
  const { can } = useAuth();
  const id = useId();
  const [selected, setSelected] = useState<string[]>([]);
  const [other, setOther] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const ready = selected.length > 0 || other.trim() !== "";

  // An own answer replaces the options and the other way round (like "Other" in Claude Code).
  const pick = (label: string) => {
    setOther("");
    setSelected((s) =>
      multiSelect ? (s.includes(label) ? s.filter((x) => x !== label) : [...s, label]) : [label]
    );
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setErr(null);
    try {
      await cockpit.answerRunQuestion(runId, qid, {
        index,
        selected,
        ...(other.trim() ? { other: other.trim() } : {}),
      });
      onDone();
    } catch (ex) {
      setErr(t("decisions.answer.failed", { message: (ex as Error).message }));
      if ((ex as { status?: number }).status === 409) onDone();
    } finally {
      setBusy(false);
    }
  };

  if (!can("onay:kendi")) return null;
  return (
    <form onSubmit={submit} className="space-y-2.5">
      <fieldset className="space-y-1.5">
        <legend className="text-sm text-gray-100">{question}</legend>
        {options.map((o, i) => (
          <label
            key={o.label}
            htmlFor={`${id}-o${i}`}
            className={`flex items-start gap-2 rounded-lg px-3 py-1.5 text-sm ring-1 cursor-pointer has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent ${selected.includes(o.label) ? "bg-accent-muted ring-indigo-400/30 text-gray-100" : "ring-white/5 text-gray-300"}`}
          >
            <input
              id={`${id}-o${i}`}
              type={multiSelect ? "checkbox" : "radio"}
              name={`${id}-opt`}
              checked={selected.includes(o.label)}
              onChange={() => pick(o.label)}
              className="mt-1"
            />
            <span>
              <span className="font-medium">{o.label}</span>
              {o.description && (
                <span className="block text-xs text-gray-500">{o.description}</span>
              )}
            </span>
          </label>
        ))}
      </fieldset>
      <div>
        <label htmlFor={`${id}-own`} className="block text-xs text-gray-400">
          {t("decisions.answer.own")}
        </label>
        <textarea
          id={`${id}-own`}
          value={other}
          maxLength={4096}
          rows={2}
          onChange={(e) => {
            setOther(e.target.value);
            if (e.target.value.trim()) setSelected([]);
          }}
          className={`mt-1 w-full rounded-lg bg-surface-2 px-3 py-2 text-sm text-gray-100 ring-1 ring-white/10 ${FOCUS}`}
        />
      </div>
      <div className="flex items-center gap-3">
        <button
          type="submit"
          disabled={!ready || busy}
          className={`rounded-lg bg-accent hover:bg-accent-hover px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50 ${FOCUS}`}
        >
          {multiSelect && selected.length > 0
            ? t("decisions.answer.sendCount", { count: selected.length })
            : t("decisions.answer.send")}
        </button>
        <span className="text-xs text-gray-500">{t("decisions.answer.final")}</span>
      </div>
      {err && (
        <p className="text-sm text-red-400" role="alert">
          {err}
        </p>
      )}
    </form>
  );
}

/** Open questions of one run, shown inline in the Run view; refetches on run_question messages. */
export function RunQuestions({ runId }: { runId: string }) {
  const { t } = useTranslation("cockpit");
  const [entries, setEntries] = useState<RunQuestionEntry[]>([]);
  const load = useCallback(() => {
    cockpit
      .runQuestions(runId)
      .then((r) => setEntries(r.questions.filter((q) => q.status === "pending")))
      .catch(() => setEntries([]));
  }, [runId]);
  useEffect(() => {
    load();
    return eventBus.subscribe((msg: WSMessage) => {
      if (msg.type === "run_question" && (msg.data as RunQuestionPayload).runId === runId) load();
    });
  }, [runId, load]);
  const open = entries.flatMap((e) =>
    e.questions.map((q, index) => ({ e, q, index })).filter((x) => !e.answers[x.index])
  );
  if (!open.length) return null;
  return (
    <section
      aria-label={t("decisions.answer.region")}
      className="border-t border-border px-4 py-3 space-y-4 bg-amber-500/5"
    >
      {open.map(({ e, q, index }) => (
        <AnswerForm
          key={`${e.qid}-${index}`}
          runId={runId}
          qid={e.qid}
          index={index}
          question={q.question}
          options={q.options}
          multiSelect={q.multiSelect}
          onDone={load}
        />
      ))}
    </section>
  );
}
