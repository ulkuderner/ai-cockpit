/** @file Login.tsx - Google sign-in page for multi-user mode. */
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router";

const KNOWN = ["alan", "dogrulanmamis", "durum", "pasif", "takas", "kurulum"];

export function Login() {
  const { t } = useTranslation("auth");
  const [params] = useSearchParams();
  const code = params.get("hata");
  const error = code
    ? KNOWN.includes(code)
      ? t(`errors.${code}`)
      : t("login.errorGeneric")
    : null;
  return (
    <div className="min-h-screen bg-surface-0 flex items-center justify-center p-4">
      <div className="card w-full max-w-sm p-6 space-y-4 text-center">
        <h1 className="text-base font-semibold text-gray-100">{t("login.title")}</h1>
        {error && (
          <p role="alert" className="text-sm text-red-400">
            {error}
          </p>
        )}
        <a
          href="/api/auth/google/start"
          className="block w-full rounded-lg bg-accent hover:bg-accent-hover px-4 py-2 text-sm font-medium text-white"
        >
          {t("login.button")}
        </a>
      </div>
    </div>
  );
}
