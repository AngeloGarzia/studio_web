import React from "react";
import { useNavigate } from "react-router-dom";
import { api, readApiError } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useLocale } from "../lib/locale";

export function RegisterPage() {
  const nav = useNavigate();
  const { refresh } = useAuth();
  const { t } = useLocale();
  const [profileName, setProfileName] = React.useState("");
  const [phone, setPhone] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [pendingMail, setPendingMail] = React.useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const result = await api.register({
        email,
        password,
        profileName: profileName || undefined,
        phone: phone || undefined
      });
      setPassword("");
      if (result && typeof result === "object" && "ok" in result && (result as { ok?: unknown }).ok === true) {
        setPendingMail(true);
        return;
      }
      await refresh();
      nav("/");
    } catch (err: unknown) {
      setPassword("");
      const parsed = readApiError(err);
      const code = parsed.code;
      if (code === "RATE_LIMITED") {
        setError(t("login.rate"));
      } else if (code === "VALIDATION_ERROR" && parsed.issues.length) {
        const msg = String(parsed.issues[0]?.message ?? "");
        if (msg.includes("PASSWORD_TOO_SHORT") || msg.includes("Too small")) {
          setError(t("register.short"));
        } else if (msg.includes("PASSWORD_NEED")) {
          setError(t("register.need"));
        } else {
          setError(t("register.invalid"));
        }
      } else {
        setError(code || t("register.error"));
      }
    }
  };

  return (
    <div className="sdg-container py-12">
      <h1 className="sdg-title">{t("register.title")}</h1>
      <p className="sdg-subtitle mt-2">{t("register.lead")}</p>

      <div className="sdg-card mx-auto mt-6 max-w-md p-5">
        {pendingMail ? (
          <p className="text-sm font-semibold text-slate-700">{t("register.pending")}</p>
        ) : (
        <form onSubmit={(e) => void submit(e)} className="space-y-4">
          <div>
            <label className="sdg-label">{t("register.name")}</label>
            <input className="sdg-input" value={profileName} onChange={(e) => setProfileName(e.target.value)} />
          </div>

          <div>
            <label className="sdg-label">{t("register.phone")}</label>
            <input className="sdg-input" value={phone} onChange={(e) => setPhone(e.target.value)} />
          </div>

          <div>
            <label className="sdg-label">{t("login.email")}</label>
            <input className="sdg-input" value={email} onChange={(e) => setEmail(e.target.value)} type="email" required />
          </div>

          <div>
            <label className="sdg-label">{t("login.password")}</label>
            <input
              className="sdg-input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              type="password"
              required
              minLength={10}
              autoComplete="new-password"
            />
            <p className="mt-1 text-xs font-semibold text-slate-500">{t("register.passwordHint")}</p>
          </div>

          {error && <div className="rounded-2xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">{error}</div>}

          <button className="sdg-btn-primary w-full" type="submit">
            {t("register.submit")}
          </button>
        </form>
        )}
      </div>
    </div>
  );
}

