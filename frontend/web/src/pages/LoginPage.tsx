import React from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { api, readApiError } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useLocale } from "../lib/locale";

const REMEMBER_KEY = "sdg_remember_login";

/** Relit l’e-mail mémorisé et retire tout mot de passe encore stocké. */
function readRememberedEmail(): string {
  try {
    const raw = localStorage.getItem(REMEMBER_KEY);
    if (!raw) return "";
    const parsed = JSON.parse(raw) as { email?: unknown; password?: unknown };
    const email = typeof parsed.email === "string" ? parsed.email : "";
    if ("password" in parsed) {
      if (email) localStorage.setItem(REMEMBER_KEY, JSON.stringify({ email }));
      else localStorage.removeItem(REMEMBER_KEY);
    } else if (!email) {
      localStorage.removeItem(REMEMBER_KEY);
    }
    return email;
  } catch {
    localStorage.removeItem(REMEMBER_KEY);
    return "";
  }
}

function writeRemembered(email: string) {
  localStorage.setItem(REMEMBER_KEY, JSON.stringify({ email }));
}

function clearRemembered() {
  localStorage.removeItem(REMEMBER_KEY);
}

export function LoginPage() {
  const nav = useNavigate();
  const location = useLocation();
  const { refresh } = useAuth();
  const { t } = useLocale();
  const rememberedEmail = React.useMemo(() => readRememberedEmail(), []);
  const [email, setEmail] = React.useState(rememberedEmail);
  const [password, setPassword] = React.useState("");
  const [remember, setRemember] = React.useState(Boolean(rememberedEmail));
  const [error, setError] = React.useState<string | null>(null);
  const [forgotOpen, setForgotOpen] = React.useState(false);
  const [forgotEmail, setForgotEmail] = React.useState(rememberedEmail);
  const [forgotBusy, setForgotBusy] = React.useState(false);
  const [forgotMsg, setForgotMsg] = React.useState<string | null>(null);
  const [forgotError, setForgotError] = React.useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await api.login(email, password);
      if (remember) writeRemembered(email.trim());
      else clearRemembered();
      setPassword("");
      await refresh();
      const next =
        location.state && typeof location.state === "object" && "next" in location.state
          ? String((location.state as { next?: unknown }).next ?? "")
          : "";
      nav(/^\/(?![/\\])/.test(next) ? next : "/", { replace: true });
    } catch (err: unknown) {
      setPassword("");
      const code = readApiError(err).code;
      if (code === "ACCOUNT_LOCKED") {
        setError(t("login.locked"));
      } else if (code === "RATE_LIMITED") {
        setError(t("login.rate"));
      } else if (code === "INVALID_CREDENTIALS") {
        setError(t("login.invalid"));
      } else {
        setError(t("login.error"));
      }
    }
  };

  const submitForgot = async (e: React.FormEvent) => {
    e.preventDefault();
    const target = forgotEmail.trim();
    setForgotBusy(true);
    setForgotError(null);
    setForgotMsg(null);
    try {
      await api.forgotPassword(target);
      setForgotMsg(t("login.forgotSent", { email: target }));
    } catch (err: unknown) {
      const code = err && typeof err === "object" && "error" in err ? String((err as { error: unknown }).error) : "";
      if (code === "MAIL_DISABLED") setForgotError(t("login.mailOff"));
      else if (code === "MAIL_SEND_FAILED") setForgotError(t("login.mailFail"));
      else if (code === "RATE_LIMITED") setForgotError(t("login.rate"));
      else setForgotError(t("login.forgotFail"));
    } finally {
      setForgotBusy(false);
    }
  };

  return (
    <div className="sdg-container py-12">
      <h1 className="sdg-title">{t("login.title")}</h1>
      <p className="sdg-subtitle mt-2">{t("login.lead")}</p>

      <div className="sdg-card mx-auto mt-6 max-w-md p-5">
        <form onSubmit={(e) => void submit(e)} className="space-y-4">
          <div>
            <label htmlFor="f-loginpage-110" className="sdg-label">{t("login.email")}</label>
            <input id="f-loginpage-110"
              className="sdg-input"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              type="email"
              required
              autoComplete="username"
            />
          </div>

          <div>
            <div className="flex items-center justify-between gap-3">
              <label htmlFor="login-password" className="sdg-label mb-0">{t("login.password")}</label>
              <button
                type="button"
                className="text-sm font-semibold text-water-800 underline-offset-2 hover:underline"
                onClick={() => {
                  setForgotOpen(true);
                  setForgotEmail(email.trim() || forgotEmail);
                  setForgotMsg(null);
                  setForgotError(null);
                }}
              >
                {t("login.forgot")}
              </button>
            </div>
            <input
              id="login-password"
              className="sdg-input mt-1"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              type="password"
              required
              autoComplete="current-password"
            />
          </div>

          <label className="flex cursor-pointer items-center gap-3 select-none">
            <input
              type="checkbox"
              className="h-4 w-4 accent-water-600"
              checked={remember}
              onChange={(e) => {
                const on = e.target.checked;
                setRemember(on);
                if (!on) clearRemembered();
              }}
            />
            <span className="text-sm font-semibold text-slate-800">{t("login.remember")}</span>
          </label>

          {error && <div className="rounded-2xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">{error}</div>}

          <button className="sdg-btn-primary w-full" type="submit">
            {t("login.submit")}
          </button>
        </form>
      </div>

      {forgotOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50 p-3 sm:items-center"
          role="presentation"
          onClick={() => setForgotOpen(false)}
        >
          <div
            className="sdg-card w-full max-w-md p-5 shadow-xl"
            role="dialog"
            aria-modal="true"
            aria-labelledby="forgot-title"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 id="forgot-title" className="text-lg font-extrabold text-slate-900">
              {t("login.forgot")}
            </h2>
            <p className="mt-1 text-sm text-slate-600">{t("login.forgotHelp")}</p>
            <form onSubmit={(e) => void submitForgot(e)} className="mt-4 space-y-4">
              <div>
                <label htmlFor="f-loginpage-189" className="sdg-label">{t("login.email")}</label>
                <input id="f-loginpage-189"
                  className="sdg-input"
                  type="email"
                  required
                  autoComplete="email"
                  value={forgotEmail}
                  onChange={(e) => setForgotEmail(e.target.value)}
                />
              </div>
              {forgotMsg ? (
                <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">{forgotMsg}</div>
              ) : null}
              {forgotError ? (
                <div className="rounded-2xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">{forgotError}</div>
              ) : null}
              <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
                <button type="button" className="sdg-btn-soft" onClick={() => setForgotOpen(false)}>
                  {t("login.close")}
                </button>
                <button type="submit" className="sdg-btn-primary" disabled={forgotBusy}>
                  {forgotBusy ? t("login.sending") : t("login.sendLink")}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </div>
  );
}
