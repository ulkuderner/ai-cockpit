/**
 * @file Suggestions.tsx
 * @description Suggestions screen: current rule-produced cards (only "Seen", nothing is applied) and a collapsed history of dismissed ones. Loads once on mount; every GET reads the task board, so there is no polling.
 * @author Caglar Ulkuderner
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { suggestionsApi, type Suggestion, type SuggestionHistoryRow } from "../lib/cockpit";
import { SuggestionCard } from "../components/SuggestionCard";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export default function Suggestions() {
  const { t, i18n } = useTranslation("cockpit");
  const [items, setItems] = useState<Suggestion[] | null>(null);
  const [history, setHistory] = useState<SuggestionHistoryRow[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const load = useCallback(() => {
    suggestionsApi.list().then(
      (r) => {
        setItems(r.items);
        setHistory(r.history);
      },
      (x) => {
        setErr(errText(x));
        setItems([]);
      }
    );
  }, []);
  useEffect(load, [load]);
  const dismiss = (s: Suggestion) =>
    suggestionsApi.dismiss(s.id, s.signature).then(
      () => {
        setItems((cur) => (cur ?? []).filter((x) => x.id !== s.id));
        // keep keyboard focus inside the page after the focused button is removed
        listRef.current?.focus();
      },
      (x) => setErr(errText(x))
    );
  const date = (iso: string) => new Date(iso).toLocaleDateString(i18n.language);
  return (
    <div className="space-y-5">
      <header>
        <h1 className="text-lg font-semibold text-gray-100">{t("suggestions.title")}</h1>
        <p className="text-xs text-gray-500">{t("suggestions.subtitle")}</p>
      </header>
      {err && (
        <div className="card p-4 text-sm text-red-400" role="alert">
          {t("suggestions.error", { message: err })}
        </div>
      )}
      <div ref={listRef} tabIndex={-1} className="outline-none">
        {items === null ? (
          <p className="text-sm text-gray-500">{t("suggestions.loading")}</p>
        ) : items.length === 0 ? (
          !err && (
            <div className="card p-6 text-center">
              <p className="text-sm text-gray-200">{t("suggestions.empty")}</p>
              <p className="text-xs text-gray-500">{t("suggestions.emptyHint")}</p>
            </div>
          )
        ) : (
          <ul aria-label={t("suggestions.list")} className="space-y-3">
            {items.map((s) => (
              <li key={s.id}>
                <SuggestionCard s={s} onDismiss={dismiss} />
              </li>
            ))}
          </ul>
        )}
      </div>
      <details className="card p-4">
        <summary className="cursor-pointer text-sm font-semibold text-gray-200">
          {t("suggestions.historyTitle")} ({history.length})
        </summary>
        {history.length === 0 ? (
          <p className="mt-2 text-xs text-gray-500">{t("suggestions.historyEmpty")}</p>
        ) : (
          <table className="mt-2 w-full text-sm">
            <thead>
              <tr>
                <th className="text-left text-[11px] uppercase text-gray-500">
                  {t("suggestions.historyCol")}
                </th>
                <th className="text-left text-[11px] uppercase text-gray-500">
                  {t("suggestions.historyDate")}
                </th>
              </tr>
            </thead>
            <tbody>
              {history.map((h) => (
                <tr key={`${h.id}:${h.signature}:${h.dismissed_at}`}>
                  <td className="py-1 text-gray-200">{h.id}</td>
                  <td className="py-1 text-gray-400 tabular-nums">{date(h.dismissed_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </details>
    </div>
  );
}
