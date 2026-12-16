/**
 * @file Models.tsx
 * @description Models and accounts screen: account registry with pool switch, local Ollama and LM Studio models, the ccr gateway card (install and config previews need an explicit confirm), the ccr request log, and the repo data label that keeps code on this machine.
 * @author Caglar Ulkuderner
 */

import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  modelsApi,
  type CcrConfigPreview,
  type CcrLogRow,
  type CcrStatus,
  type LocalModels,
  type ModelAccount,
  type RepoLabel,
  type RepoLabelValue,
  type RoutingConfig,
  type RoutingOutcomeRow,
} from "../lib/cockpit";
import { DirPicker, useModal } from "./Community";

const BTN =
  "rounded-lg border border-border bg-surface-2 px-3 py-1.5 text-xs text-gray-200 hover:bg-surface-4 disabled:opacity-40 disabled:cursor-not-allowed";
const BTN_PRIMARY =
  "rounded-lg bg-accent hover:bg-accent-hover px-3 py-1.5 text-xs font-medium text-white";
const BADGE = "rounded-full px-2 py-0.5 text-[11px] ring-1";
const GREEN = "bg-emerald-500/10 text-emerald-300 ring-emerald-400/25";
const AMBER = "bg-amber-500/10 text-amber-300 ring-amber-400/25";
const RED = "bg-red-500/10 text-red-300 ring-red-400/25";
const GRAY = "bg-surface-5 text-gray-300 ring-white/5";
const NOTE = "text-xs text-gray-500";
const TH = "px-4 py-2 text-left text-[11px] font-medium uppercase tracking-wide text-gray-500";
const TD = "px-4 py-2 text-sm text-gray-200 align-top";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const gb = (n: number) => (n / 1024 ** 3).toFixed(1);

/** Small on/off switch exposed as `role="switch"`; a disabled one carries its reason as title. */
function Switch({
  checked,
  onChange,
  label,
  disabled,
  title,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      title={title}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 flex-shrink-0 items-center rounded-full transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${checked ? "bg-blue-500" : "bg-surface-4"}`}
    >
      <span
        className="inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform"
        style={{ transform: checked ? "translateX(18px)" : "translateX(3px)" }}
      />
    </button>
  );
}

function AddAccountDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation("cockpit");
  const ref = useModal(onClose, false);
  const [provider, setProvider] = useState("");
  const [account, setAccount] = useState("");
  const [keyEnv, setKeyEnv] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    modelsApi
      .addAccount({
        type: "api_key",
        provider,
        account,
        key_env: keyEnv,
        ...(baseUrl ? { base_url: baseUrl } : {}),
      })
      .then(onDone, (x) => setErr(errText(x)));
  };
  const field =
    "mt-1 w-full rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm text-gray-100";
  return (
    <div
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-account-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm"
    >
      <form onSubmit={submit} className="card w-full max-w-md space-y-3 p-5">
        <h2 id="add-account-title" className="text-base font-semibold text-gray-100">
          {t("models.addTitle")}
        </h2>
        <label className="block text-xs text-gray-400">
          {t("models.provider")}
          <input
            required
            value={provider}
            onChange={(e) => setProvider(e.target.value)}
            className={field}
          />
        </label>
        <label className="block text-xs text-gray-400">
          {t("models.accountName")}
          <input
            required
            value={account}
            onChange={(e) => setAccount(e.target.value)}
            className={field}
          />
        </label>
        <label className="block text-xs text-gray-400">
          {t("models.envName")}
          <input
            required
            value={keyEnv}
            onChange={(e) => setKeyEnv(e.target.value)}
            placeholder="OPENROUTER_API_KEY"
            className={`${field} font-mono`}
          />
        </label>
        <label className="block text-xs text-gray-400">
          {t("models.baseUrl")}
          <input
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            className={`${field} font-mono`}
          />
        </label>
        <p className={NOTE}>{t("models.noValue")}</p>
        {err && (
          <p className="text-xs text-red-400" role="alert">
            {err}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={BTN}>
            {t("models.cancel")}
          </button>
          <button type="submit" className={BTN_PRIMARY}>
            {t("models.add")}
          </button>
        </div>
      </form>
    </div>
  );
}

function Accounts() {
  const { t } = useTranslation("cockpit");
  const [items, setItems] = useState<ModelAccount[]>([]);
  const [adding, setAdding] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => {
    modelsApi.accounts().then(setItems, (x) => setErr(errText(x)));
  }, []);
  useEffect(load, [load]);
  const fail = (x: unknown) => setErr(errText(x));
  const typeLabel = { subscription: "typeSub", api_key: "typeKey", local: "typeLocal" } as const;
  const typeStyle = { subscription: AMBER, api_key: AMBER, local: GREEN } as const;
  return (
    <section className="card overflow-hidden" aria-labelledby="accounts-title">
      <h2 id="accounts-title" className="px-4 pt-4 text-sm font-semibold text-gray-100">
        {t("models.accountsTitle")}
      </h2>
      <table className="mt-2 w-full">
        <thead>
          <tr>
            {["colProvider", "colAccount", "colType", "colLimit", "colPool"].map((k) => (
              <th key={k} className={TH}>
                {t(`models.${k}`)}
              </th>
            ))}
            <th />
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {items.map((a) => {
            const reason =
              a.type === "subscription"
                ? t("models.poolSubReason")
                : a.type === "local"
                  ? t("models.poolLocalReason")
                  : undefined;
            return (
              <tr key={a.id}>
                <td className={TD}>{a.provider}</td>
                <td className={TD}>{a.account}</td>
                <td className={TD}>
                  <span className={`${BADGE} ${typeStyle[a.type]}`}>
                    {t(`models.${typeLabel[a.type]}`)}
                  </span>
                </td>
                <td className={`${TD} text-gray-400`}>
                  {t(`models.limit_${a.limit_source}`, { defaultValue: a.limit_source })}
                </td>
                <td className={TD}>
                  <Switch
                    checked={a.pool}
                    disabled={a.type !== "api_key"}
                    title={reason}
                    label={t("models.poolLabel", { name: a.account })}
                    onChange={(v) => modelsApi.setPool(a.id, v).then(load, fail)}
                  />
                  {a.type === "subscription" && <p className={NOTE}>{t("models.subScope")}</p>}
                  {a.key_env && (
                    <p className={NOTE}>
                      {t("models.envVar")}: <span className="font-mono">{a.key_env}</span>
                    </p>
                  )}
                </td>
                <td className={TD}>
                  {a.type !== "subscription" && (
                    <button
                      type="button"
                      className={BTN}
                      onClick={() => modelsApi.removeAccount(a.id).then(load, fail)}
                    >
                      {t("models.remove")}
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {err && (
        <p className="px-4 py-2 text-xs text-red-400" role="alert">
          {err}
        </p>
      )}
      <div className="border-t border-border p-4">
        <button type="button" className={BTN_PRIMARY} onClick={() => setAdding(true)}>
          {t("models.addAccount")}
        </button>
      </div>
      {adding && (
        <AddAccountDialog
          onClose={() => setAdding(false)}
          onDone={() => {
            setAdding(false);
            load();
          }}
        />
      )}
    </section>
  );
}

function LocalModelsSection() {
  const { t } = useTranslation("cockpit");
  const [data, setData] = useState<LocalModels | null>(null);
  useEffect(() => {
    modelsApi.localModels().then(setData, () => setData(null));
  }, []);
  const state = (running: boolean) => (
    <span className={`${BADGE} ${running ? GREEN : RED}`}>
      {running ? t("models.running") : t("models.stopped")}
    </span>
  );
  const loadedBadge = (loaded: boolean | null) => (
    <span className={`${BADGE} ${loaded ? GREEN : GRAY}`}>
      {loaded ? t("models.loaded") : t("models.notLoaded")}
    </span>
  );
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <section className="card p-4" aria-labelledby="ollama-title">
        <div className="flex items-center gap-2">
          <h2 id="ollama-title" className="text-sm font-semibold text-gray-100">
            Ollama
          </h2>
          {data && state(data.ollama.running)}
        </div>
        <table className="mt-2 w-full">
          <tbody>
            {data?.ollama.models.map((m) => (
              <tr key={m.name}>
                <td className="py-1 font-mono text-sm text-gray-200">
                  {m.name}{" "}
                  {m.cloud ? (
                    <span className={`${BADGE} ${AMBER}`}>{t("models.cloud")}</span>
                  ) : (
                    loadedBadge(m.loaded)
                  )}
                </td>
                <td className="py-1 text-right">
                  {m.loaded && m.size_vram != null && m.size ? (
                    <>
                      <div className="h-1.5 w-28 rounded bg-surface-4" role="presentation">
                        <div
                          className="h-1.5 rounded bg-emerald-400"
                          style={{ width: `${Math.min(100, (m.size_vram / m.size) * 100)}%` }}
                        />
                      </div>
                      <span className="text-xs text-gray-500">
                        {gb(m.size_vram)} / {gb(m.size)} GB
                      </span>
                    </>
                  ) : (
                    <span className="text-xs text-gray-500">-</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className={`${NOTE} mt-2`}>{t("models.cloudNote")}</p>
      </section>
      <section className="card p-4" aria-labelledby="lms-title">
        <div className="flex items-center gap-2">
          <h2 id="lms-title" className="text-sm font-semibold text-gray-100">
            LM Studio
          </h2>
          {data && state(data.lmstudio.running)}
        </div>
        <table className="mt-2 w-full">
          <tbody>
            {data?.lmstudio.models.map((m) => (
              <tr key={m.id}>
                <td className="py-1 font-mono text-sm text-gray-200">
                  {m.id} {loadedBadge(m.loaded)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className={`${NOTE} mt-2`}>{t("models.lmNote")}</p>
      </section>
    </div>
  );
}

function CcrCard() {
  const { t } = useTranslation("cockpit");
  const [status, setStatus] = useState<CcrStatus | null>(null);
  const [command, setCommand] = useState<string | null>(null);
  const [installOut, setInstallOut] = useState<string | null>(null);
  const [preview, setPreview] = useState<CcrConfigPreview | null>(null);
  const [confirmWrite, setConfirmWrite] = useState(false);
  const [written, setWritten] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const loadStatus = useCallback(() => {
    modelsApi.ccrStatus().then(setStatus, (x) => setErr(errText(x)));
  }, []);
  useEffect(() => {
    loadStatus();
    modelsApi.ccrConfigPreview().then(setPreview, (x) => setErr(errText(x)));
  }, [loadStatus]);
  const fail = (x: unknown) => setErr(errText(x));
  return (
    <section className="card space-y-3 p-4" aria-labelledby="ccr-title">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="ccr-title" className="text-sm font-semibold text-gray-100">
          Claude Code Router
        </h2>
        {status && (
          <span className={`${BADGE} ${status.installed ? GREEN : GRAY}`}>
            {status.installed
              ? `${t("models.installed")}${status.version ? ` ${status.version}` : ""}`
              : t("models.notInstalled")}
          </span>
        )}
        {status && (
          <span className="flex items-center gap-1.5 text-xs text-gray-400">
            <span
              className={`h-1.5 w-1.5 rounded-full ${status.gateway.up ? "bg-emerald-400" : "bg-red-400"}`}
            />
            {status.gateway.up
              ? t("models.gatewayUp", { addr: `${status.gateway.host}:${status.gateway.port}` })
              : t("models.gatewayDown")}
          </span>
        )}
      </div>
      {!status?.installed && (
        <div className="space-y-2">
          <button
            type="button"
            className={BTN}
            onClick={() =>
              modelsApi.ccrInstallPreview().then((p) => setCommand(p.command.join(" ")), fail)
            }
          >
            {t("models.showInstall")}
          </button>
          {command && (
            <>
              <p className={NOTE}>{t("models.installNote")}</p>
              <pre className="rounded-lg bg-surface-2 p-3 font-mono text-xs text-gray-200">
                {command}
              </pre>
              <button
                type="button"
                className={BTN_PRIMARY}
                onClick={() =>
                  modelsApi.ccrInstall().then((r) => {
                    setInstallOut(r.output);
                    loadStatus();
                  }, fail)
                }
              >
                {t("models.confirmInstall")}
              </button>
            </>
          )}
          {installOut && (
            <pre className="max-h-40 overflow-auto rounded-lg bg-surface-2 p-3 text-xs text-gray-400">
              {installOut}
            </pre>
          )}
        </div>
      )}
      {preview && (
        <div className="space-y-2">
          <p className={NOTE}>{t("models.configPreview")}</p>
          <pre className="max-h-64 overflow-auto rounded-lg bg-surface-2 p-3 font-mono text-xs text-gray-200">
            {JSON.stringify(preview.redacted, null, 2)}
          </pre>
          <p className={NOTE}>{t("models.keyNote")}</p>
          {preview.skipped.length > 0 && (
            <>
              <p className="text-xs text-amber-300">{t("models.skipped")}</p>
              <ul className={`${NOTE} list-disc pl-5`}>
                {preview.skipped.map((s) => (
                  <li key={s.id}>
                    {s.id}: {s.reason}
                  </li>
                ))}
              </ul>
            </>
          )}
          {preview.warnings.length > 0 && (
            <>
              <p className="text-xs text-amber-300">{t("models.warnings")}</p>
              <ul className={`${NOTE} list-disc pl-5`}>
                {preview.warnings.map((s) => (
                  <li key={s.id}>
                    {s.id}: {s.reason}
                  </li>
                ))}
              </ul>
            </>
          )}
          {preview.writable ? (
            <button
              type="button"
              className={confirmWrite ? BTN_PRIMARY : BTN}
              onClick={() =>
                confirmWrite
                  ? modelsApi.ccrConfigWrite().then((r) => {
                      setWritten(r.path);
                      setConfirmWrite(false);
                    }, fail)
                  : setConfirmWrite(true)
              }
            >
              {confirmWrite ? t("models.confirmWrite") : t("models.writeConfig")}
            </button>
          ) : (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
              {t("models.sqliteNote")}
            </div>
          )}
          {written && <p className={NOTE}>{t("models.written", { path: written })}</p>}
        </div>
      )}
      {err && (
        <p className="text-xs text-red-400" role="alert">
          {err}
        </p>
      )}
    </section>
  );
}

function RequestLogs() {
  const { t } = useTranslation("cockpit");
  const [data, setData] = useState<{ items: CcrLogRow[]; note: string | null } | null>(null);
  useEffect(() => {
    modelsApi.ccrLogs().then(setData, () => setData({ items: [], note: "unreadable" }));
  }, []);
  const tokens = (r: CcrLogRow) =>
    r.input_tokens == null && r.output_tokens == null
      ? "-"
      : ((r.input_tokens ?? 0) + (r.output_tokens ?? 0)).toLocaleString("tr-TR");
  return (
    <section className="card overflow-hidden" aria-labelledby="logs-title">
      <h2 id="logs-title" className="px-4 pt-4 text-sm font-semibold text-gray-100">
        {t("models.logsTitle")}
      </h2>
      {data && data.items.length > 0 ? (
        <table className="mt-2 w-full">
          <thead>
            <tr>
              {["colProvider", "colModel", "colTokens", "colCost", "colStatus", "colDuration"].map(
                (k) => (
                  <th key={k} className={TH}>
                    {t(`models.${k}`)}
                  </th>
                )
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {data.items.map((r, i) => (
              <tr key={i}>
                <td className={TD}>{r.provider ?? "-"}</td>
                <td className={`${TD} font-mono`}>{r.model ?? "-"}</td>
                <td className={TD}>{tokens(r)}</td>
                <td className={TD}>{r.cost_usd == null ? "-" : `$${r.cost_usd.toFixed(2)}`}</td>
                <td className={TD}>
                  <span className={`${BADGE} ${Number(r.status) >= 400 ? RED : GREEN}`}>
                    {r.status ?? "-"}
                  </span>
                </td>
                <td className={TD}>
                  {r.duration_ms == null
                    ? "-"
                    : `${(r.duration_ms / 1000).toFixed(1)} ${t("models.sec")}`}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        data && (
          <p className="p-4 text-xs text-gray-500">
            {t("models.noLogs")}{" "}
            <span className={`${BADGE} ${GRAY}`}>
              {t(`models.note_${data.note ?? "empty"}`, { defaultValue: data.note ?? "" })}
            </span>
          </p>
        )
      )}
    </section>
  );
}

function RepoLabelPanel() {
  const { t } = useTranslation("cockpit");
  const [cwd, setCwd] = useState("");
  const [picking, setPicking] = useState(false);
  const [info, setInfo] = useState<RepoLabel | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [enforce, setEnforce] = useState(false);
  const load = useCallback((dir: string) => {
    if (!dir.startsWith("/")) return setInfo(null);
    modelsApi.repoLabel(dir).then(
      (r) => {
        setInfo(r);
        setEnforce(r.enforceUnlabeled);
        setErr(null);
      },
      (x) => {
        setInfo(null);
        setErr(errText(x));
      }
    );
  }, []);
  useEffect(() => load(cwd), [cwd, load]);
  const set = (label: RepoLabelValue) =>
    modelsApi.setRepoLabel(cwd, label).then(
      () => load(cwd),
      (x) => setErr(errText(x))
    );
  return (
    <section className="card space-y-3 p-4" aria-labelledby="repo-title">
      <h2 id="repo-title" className="text-sm font-semibold text-gray-100">
        {t("models.repoTitle")}
      </h2>
      <div className="flex gap-2">
        <input
          value={cwd}
          onChange={(e) => setCwd(e.target.value)}
          aria-label={t("models.repoPath")}
          placeholder="/Users/.../repo"
          className="flex-1 rounded-lg border border-border bg-surface-2 px-3 py-2 font-mono text-xs text-gray-100"
        />
        <button type="button" className={BTN} onClick={() => setPicking(true)}>
          {t("models.pick")}
        </button>
      </div>
      {info && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`${BADGE} ${info.label === "local-only" ? RED : GREEN}`}>
              {info.label === "local-only" ? t("models.localOnly") : t("models.cloudOk")}
            </span>
            {!info.explicit && <span className={`${BADGE} ${GRAY}`}>{t("models.unlabeled")}</span>}
            {info.hint && (
              <span className={`${BADGE} ${AMBER}`}>
                {t("models.hint", {
                  label: info.hint === "local-only" ? t("models.localOnly") : t("models.cloudOk"),
                })}
              </span>
            )}
          </div>
          <div className="flex gap-2">
            <button type="button" className={BTN} onClick={() => set("cloud-ok")}>
              {t("models.cloudOk")}
            </button>
            <button type="button" className={BTN} onClick={() => set("local-only")}>
              {t("models.localOnly")}
            </button>
          </div>
        </div>
      )}
      {err && (
        <p className="text-xs text-red-400" role="alert">
          {err}
        </p>
      )}
      <div className="flex items-center justify-between gap-4 border-t border-border pt-3">
        <div>
          <p className="text-sm text-gray-200">{t("models.enforce")}</p>
          <p className={NOTE}>{t("models.enforceNote")}</p>
        </div>
        <Switch
          checked={enforce}
          label={t("models.enforce")}
          onChange={(v) =>
            modelsApi.setEnforceUnlabeled(v).then(
              () => setEnforce(v),
              (x) => setErr(errText(x))
            )
          }
        />
      </div>
      {picking && (
        <DirPicker
          start={cwd}
          onClose={() => setPicking(false)}
          onPick={(p) => {
            setCwd(p);
            setPicking(false);
          }}
        />
      )}
    </section>
  );
}

const RUN_KINDS = ["headless", "conversation", "flow_step"] as const;
const LOOP_FIELDS = [
  "repeat_window",
  "repeat_count",
  "error_repeat",
  "idle_minutes",
  "idle_tokens",
] as const;
const INPUT =
  "rounded-md border border-border bg-surface-2 px-2 py-1 text-xs text-gray-100 focus:outline-none focus:border-accent/50";

const chainText = (c: string[]) => c.join(" > ");
const parseChain = (s: string) =>
  s
    .split(">")
    .map((x) => x.trim())
    .filter(Boolean);

type RuleDraft = { id: string; project: string; run_kind: string; chain: string };

/**
 * Routing section: local model, default chain, rules, loop thresholds and per-link outcomes.
 * Reading the config needs the admin permission; for other roles the request fails and the
 * section stays hidden.
 */
function RoutingSection() {
  const { t } = useTranslation("cockpit");
  const [cfg, setCfg] = useState<RoutingConfig | null>(null);
  const [available, setAvailable] = useState(false);
  const [localOptions, setLocalOptions] = useState<string[]>([]);
  const [chain, setChain] = useState("");
  const [rules, setRules] = useState<RuleDraft[]>([]);
  const [outcomes, setOutcomes] = useState<RoutingOutcomeRow[]>([]);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const apply = (c: RoutingConfig) => {
    setCfg(c);
    setChain(chainText(c.default_chain));
    setRules(
      c.rules.map((r) => ({
        id: r.id,
        project: r.project ?? "",
        run_kind: r.run_kind ?? "",
        chain: chainText(r.chain),
      }))
    );
  };

  useEffect(() => {
    modelsApi.routing().then(
      (r) => {
        apply(r.config);
        setAvailable(r.local.available);
      },
      () => setCfg(null)
    );
    modelsApi.runModels().then(
      (r) =>
        setLocalOptions(
          r.items.filter((i) => i.id.startsWith("ollama:")).map((i) => i.id.slice("ollama:".length))
        ),
      () => setLocalOptions([])
    );
    modelsApi.routingOutcomes().then(
      (r) => setOutcomes(r.items),
      () => setOutcomes([])
    );
  }, []);

  if (!cfg) return null;

  const setLoop = (k: (typeof LOOP_FIELDS)[number], v: string) =>
    setCfg({ ...cfg, loop: { ...cfg.loop, [k]: Number(v) } });
  const patchRule = (i: number, p: Partial<RuleDraft>) =>
    setRules(rules.map((r, j) => (j === i ? { ...r, ...p } : r)));

  const save = async () => {
    setSaving(true);
    setMsg(null);
    try {
      const body = {
        ...cfg,
        default_chain: parseChain(chain),
        rules: rules.map((r) => ({
          id: r.id,
          project: r.project.trim() || null,
          ...(r.run_kind ? { run_kind: r.run_kind as (typeof RUN_KINDS)[number] } : {}),
          chain: parseChain(r.chain),
        })),
      };
      apply(await modelsApi.setRouting(body));
      setMsg(t("models.routing.saved"));
    } catch (e) {
      setMsg(errText(e));
    } finally {
      setSaving(false);
    }
  };

  const pct = (n: number) => `${Math.round(n * 100)}%`;
  const localNames =
    cfg.local_model && !localOptions.includes(cfg.local_model)
      ? [cfg.local_model, ...localOptions]
      : localOptions;

  return (
    <section className="card p-4 space-y-3" aria-labelledby="routing-title">
      <h2 id="routing-title" className="text-sm font-semibold text-gray-100">
        {t("models.routing.title")}
      </h2>
      <div className="flex flex-wrap items-end gap-4">
        <label className="block text-xs text-gray-400">
          {t("models.routing.localModel")}
          <select
            className={`${INPUT} mt-1 block`}
            value={cfg.local_model ?? ""}
            onChange={(e) => setCfg({ ...cfg, local_model: e.target.value || null })}
          >
            <option value="">{t("models.routing.noLocal")}</option>
            {localNames.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <label className="block flex-1 min-w-[16rem] text-xs text-gray-400">
          {t("models.routing.defaultChain")}
          <input
            className={`${INPUT} mt-1 block w-full font-mono`}
            value={chain}
            onChange={(e) => setChain(e.target.value)}
          />
        </label>
      </div>
      <p className={NOTE}>{t("models.routing.chainHint")}</p>
      {!available && (
        <p className={`${NOTE} text-amber-300`} role="status">
          {t("models.routing.noLocalWarning")}
        </p>
      )}
      <div>
        <h3 className="text-xs font-medium text-gray-300">{t("models.routing.rules")}</h3>
        {rules.length > 0 && (
          <table className="mt-1 w-full">
            <thead>
              <tr>
                <th className={TH}>{t("models.routing.colProject")}</th>
                <th className={TH}>{t("models.routing.colKind")}</th>
                <th className={TH}>{t("models.routing.colChain")}</th>
                <th className={TH} />
              </tr>
            </thead>
            <tbody>
              {rules.map((r, i) => (
                <tr key={r.id}>
                  <td className={TD}>
                    <input
                      aria-label={t("models.routing.colProject")}
                      className={`${INPUT} w-full font-mono`}
                      placeholder={t("models.routing.anyProject")}
                      value={r.project}
                      onChange={(e) => patchRule(i, { project: e.target.value })}
                    />
                  </td>
                  <td className={TD}>
                    <select
                      aria-label={t("models.routing.colKind")}
                      className={INPUT}
                      value={r.run_kind}
                      onChange={(e) => patchRule(i, { run_kind: e.target.value })}
                    >
                      <option value="">{t("models.routing.anyKind")}</option>
                      {RUN_KINDS.map((k) => (
                        <option key={k} value={k}>
                          {k}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className={TD}>
                    <input
                      aria-label={t("models.routing.colChain")}
                      className={`${INPUT} w-full font-mono`}
                      value={r.chain}
                      onChange={(e) => patchRule(i, { chain: e.target.value })}
                    />
                  </td>
                  <td className={TD}>
                    <button
                      type="button"
                      className={BTN}
                      onClick={() => setRules(rules.filter((_, j) => j !== i))}
                    >
                      {t("models.routing.deleteRule")}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <button
          type="button"
          className={`${BTN} mt-2`}
          onClick={() =>
            setRules([
              ...rules,
              {
                id: `r${Date.now().toString(36)}`,
                project: "",
                run_kind: "",
                chain: chain,
              },
            ])
          }
        >
          {t("models.routing.addRule")}
        </button>
      </div>
      <div>
        <h3 className="text-xs font-medium text-gray-300">{t("models.routing.thresholds")}</h3>
        <div className="mt-1 flex flex-wrap gap-3">
          {LOOP_FIELDS.map((k) => (
            <label key={k} className="block text-xs text-gray-400">
              {t(`models.routing.loop.${k}`)}
              <input
                type="number"
                min={1}
                className={`${INPUT} mt-1 block w-24`}
                value={cfg.loop[k]}
                onChange={(e) => setLoop(k, e.target.value)}
              />
            </label>
          ))}
          <label className="block text-xs text-gray-400">
            {t("models.routing.maxHandoffs")}
            <input
              type="number"
              min={1}
              max={10}
              className={`${INPUT} mt-1 block w-24`}
              value={cfg.max_handoffs}
              onChange={(e) => setCfg({ ...cfg, max_handoffs: Number(e.target.value) })}
            />
          </label>
        </div>
      </div>
      <div className="flex items-center gap-3">
        <button type="button" className={BTN_PRIMARY} disabled={saving} onClick={save}>
          {t("models.routing.save")}
        </button>
        {msg && (
          <span className={NOTE} role="status">
            {msg}
          </span>
        )}
      </div>
      <div>
        <h3 className="text-xs font-medium text-gray-300">{t("models.routing.outcomes")}</h3>
        {outcomes.length === 0 ? (
          <p className={NOTE}>{t("models.routing.noOutcomes")}</p>
        ) : (
          <table className="mt-1 w-full">
            <thead>
              <tr>
                <th className={TH}>{t("models.routing.colLink")}</th>
                <th className={TH}>{t("models.routing.colRuns")}</th>
                <th className={TH}>{t("models.routing.colCompleted")}</th>
                <th className={TH}>{t("models.routing.colLoop")}</th>
                <th className={TH}>{t("models.routing.colAvg")}</th>
              </tr>
            </thead>
            <tbody>
              {outcomes.map((o) => (
                <tr key={o.link}>
                  <td className={`${TD} font-mono`}>{o.link}</td>
                  <td className={TD}>{o.runs}</td>
                  <td className={TD}>{pct(o.completed_rate)}</td>
                  <td className={TD}>{pct(o.loop_rate)}</td>
                  <td className={TD}>
                    {o.avg_ms == null
                      ? "-"
                      : t("models.routing.minutes", { n: Math.round(o.avg_ms / 60000) })}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}

export default function Models() {
  const { t } = useTranslation("cockpit");
  return (
    <div className="space-y-5">
      <header>
        <h1 className="text-lg font-semibold text-gray-100">{t("models.title")}</h1>
        <p className="text-xs text-gray-500">{t("models.subtitle")}</p>
      </header>
      <Accounts />
      <LocalModelsSection />
      <CcrCard />
      <RequestLogs />
      <RepoLabelPanel />
      <RoutingSection />
    </div>
  );
}
