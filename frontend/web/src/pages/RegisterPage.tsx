import React from "react";
import { api, readApiError } from "../lib/api";
import { useLocale } from "../lib/locale";

export function RegisterPage() {
  const { t } = useLocale();
  const [profileName, setProfileName] = React.useState("");
  const [phone, setPhone] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [pendingMail, setPendingMail] = React.useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await api.register({
        email,
        profileName: profileName || undefined,
        phone: phone || undefined
      });
      setPendingMail(true);
    } catch (err: unknown) {
      const code = readApiError(err).code;
      if (code === "RATE_LIMITED") setError(t("login.rate"));
      else if (code === "VALIDATION_ERROR") setError(t("register.invalid"));
      else if (code === "MAIL_DISABLED") setError(t("booking.error.mail"));
      else setError(t("register.error"));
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
            <label htmlFor="f-registerpage-43" className="sdg-label">{t("register.name")}</label>
            <input id="f-registerpage-43" className="sdg-input" value={profileName} onChange={(e) => setProfileName(e.target.value)} />
          </div>

          <div>
            <label htmlFor="f-registerpage-48" className="sdg-label">{t("register.phone")}</label>
            <input id="f-registerpage-48" className="sdg-input" value={phone} onChange={(e) => setPhone(e.target.value)} />
          </div>

          <div>
            <label htmlFor="f-registerpage-53" className="sdg-label">{t("login.email")}</label>
            <input id="f-registerpage-53" className="sdg-input" value={email} onChange={(e) => setEmail(e.target.value)} type="email" required />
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

