/**
 * @file SuggestionCard.tsx
 * @description One suggestion card with a single "Seen" action, plus the short strip shown above the community board. Nothing here applies a suggestion.
 * @author Caglar Ulkuderner
 */

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { suggestionsApi, type Suggestion } from "../lib/cockpit";

const RULE_NO: Record<Suggestion["rule"], number> = {
  "fix-rounds": 1,
  "weekly-local": 2,
  "five-hour-switch": 3,
  "repeat-finding": 4,
  "stale-task": 5,
  "headroom-learn": 6,
};

/** Picks the text key; a missing model or owner uses its own sentence instead of printing "null". */
export function suggestionKey(s: Suggestion): string {
  if (s.rule === "fix-rounds" && s.params.to == null) return "suggestions.fixRoundsNoModel";
  if (s.rule === "stale-task" && s.params.owner == null) return "suggestions.staleTaskNoOwner";
  return s.titleKey;
}

export function SuggestionCard({
  s,
  onDismiss,
}: {
  s: Suggestion;
  onDismiss: (s: Suggestion) => void;
}) {
  const { t } = useTranslation("cockpit");
  const title = t(`suggestions.heading.${s.rule}`);
  const [confirming, setConfirming] = useState(false);
  const [applied, setApplied] = useState<"ok" | "fail" | null>(null);
  const applyLearn = () =>
    suggestionsApi.applyLearn(String(s.params.project), s.signature).then(
      () => setApplied("ok"),
      () => setApplied("fail")
    );
  return (
    <div className="card p-4 space-y-2">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-sm font-medium text-gray-100">{title}</h3>
        <span className="rounded-full px-2 py-0.5 text-[11px] ring-1 bg-surface-5 text-gray-300 ring-white/5">
          {t("suggestions.rule", { n: RULE_NO[s.rule] })}
        </span>
      </div>
      <p className="text-xs text-gray-400">{t(suggestionKey(s), s.params)}</p>
      {s.rule === "headroom-learn" && applied === null && (
        <div className="flex flex-wrap gap-2">
          {confirming ? (
            <>
              <span className="text-xs text-gray-400">
                {t("suggestions.learnConfirm", { file: `${s.params.project}/CLAUDE.local.md` })}
              </span>
              <ul className="w-full list-disc pl-5 text-xs text-gray-300">
                {(Array.isArray(s.params.items) ? s.params.items : []).map((it, i) => (
                  <li key={i}>{String(it)}</li>
                ))}
              </ul>
              <button type="button" className="btn-primary text-xs" onClick={applyLearn}>
                {t("suggestions.learnConfirmButton")}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn-secondary text-xs"
              onClick={() => setConfirming(true)}
            >
              {t("suggestions.learnApply")}
            </button>
          )}
        </div>
      )}
      {applied && (
        <p className="text-xs text-gray-400">
          {t(applied === "ok" ? "suggestions.learnApplied" : "suggestions.learnFailed")}
        </p>
      )}
      {s.audience.includes("leader") && (
        <p className="text-xs text-gray-500">{t("suggestions.leaderNote")}</p>
      )}
      <button
        type="button"
        aria-label={t("suggestions.dismissLabel", { title })}
        onClick={() => onDismiss(s)}
        className="rounded-lg border border-border bg-surface-2 px-3 py-1.5 text-xs text-gray-200 hover:bg-surface-4"
      >
        {t("suggestions.dismiss")}
      </button>
    </div>
  );
}

/** Up to 3 cards above the community board; renders nothing when empty or when the request fails. */
export function SuggestionStrip() {
  const { t } = useTranslation("cockpit");
  const [items, setItems] = useState<Suggestion[]>([]);
  useEffect(() => {
    suggestionsApi.list().then(
      (r) => setItems(r.items),
      () => setItems([])
    );
  }, []);
  if (items.length === 0) return null;
  const dismiss = (s: Suggestion) =>
    suggestionsApi.dismiss(s.id, s.signature).then(
      () => setItems((cur) => cur.filter((x) => x.id !== s.id)),
      () => undefined
    );
  return (
    <section aria-labelledby="suggestion-strip-title" className="space-y-2">
      <div className="flex items-baseline justify-between">
        <h2 id="suggestion-strip-title" className="text-sm font-semibold text-gray-200">
          {t("suggestions.stripTitle")}
        </h2>
        {items.length > 3 && (
          <Link to="/suggestions" className="text-xs text-indigo-300 hover:underline">
            {t("suggestions.more", { count: items.length })}
          </Link>
        )}
      </div>
      <ul className="grid gap-3 md:grid-cols-3">
        {items.slice(0, 3).map((s) => (
          <li key={s.id}>
            <SuggestionCard s={s} onDismiss={dismiss} />
          </li>
        ))}
      </ul>
    </section>
  );
}
