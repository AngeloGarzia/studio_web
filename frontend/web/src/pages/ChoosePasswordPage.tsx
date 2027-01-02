import React from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useLocale } from "../lib/locale";

export function ChoosePasswordPage() {
  const nav = useNavigate();
  const { refresh } = useAuth();
  const { t } = useLocale();
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  const [password, setPassword] = React.useState("");
  const [confirm, setConfirm] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [profile, setProfile] = React.useState<{ profileName: string; phone: string; residenceAddress?: string } | null>(null);
  const [loading, setLoading] = React.useState(Boolean(token));

  React.useEffect(() => {
    if (!token) return;
    let live = true;
    api
      .setupPasswordDetails(token)
      .then((d) => {
        if (live && d.confirmProfile) setProfile({ profileName: d.profileName ?? "", phone: d.phone ?? "", ...(d.residenceAddress ? { residenceAddress: d.residenceAddress } : {}) });
      })
      .catch((err: unknown) => {
        const code = err && typeof err === "object" && "error" in err ? String((err as { error: unknown }).error) : "";
        if (!live) return;
        if (code === "TOKEN_EXPIRED") setError(t("password.expired"));
        else if (code === "TOKEN_INVALID") setError(t("password.used"));
      })
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [token, t]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) {
      setError(t("password.invalid"));
      return;
    }
    if (password.length < 10 || !/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
      setError(t("password.rules"));
      return;
    }
    if (password !== confirm) {
      setError(t("password.mismatch"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.setupPassword(token, password, profile ?? undefined);
      setPassword("");
      setConfirm("");
      await refresh();
      nav("/");
    } catch (err: unknown) {
      const code = err && typeof err === "object" && "error" in err ? String((err as { error: unknown }).error) : "";
      if (code === "TOKEN_EXPIRED") setError(t("password.expired"));
      else if (code === "TOKEN_INVALID") setError(t("password.used"));
      else if (code === "RATE_LIMITED") setError(t("login.rate"));
      else setError(t("password.saveFail"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="sdg-container py-12">
      <h1 className="sdg-title">{t("password.title")}</h1>
      <p className="sdg-subtitle mt-2">{t("password.lead")}</p>
      <div className="sdg-card mx-auto mt-6 max-w-md p-5">
        <form onSubmit={(e) => void submit(e)} className="space-y-4">
          {profile ? (
            <>
              <p className="text-sm text-slate-700">{t("password.profileLead")}</p>
              <div>
                <label htmlFor="setup-name" className="sdg-label">{t("password.name")}</label>
                <input id="setup-name" className="sdg-input" maxLength={120} autoComplete="name" value={profile.profileName} onChange={(e) => setProfile({ ...profile, profileName: e.target.value })} />
              </div>
              <div>
                <label htmlFor="setup-phone" className="sdg-label">{t("password.phone")}</label>
                <input id="setup-phone" className="sdg-input" type="tel" maxLength={40} autoComplete="tel" value={profile.phone} onChange={(e) => setProfile({ ...profile, phone: e.target.value })} />
              </div>
              {profile.residenceAddress !== undefined ? (
                <div>
                  <label htmlFor="setup-address" className="sdg-label">{t("password.address")}</label>
                  <input id="setup-address" className="sdg-input" maxLength={300} autoComplete="street-address" value={profile.residenceAddress} onChange={(e) => setProfile({ ...profile, residenceAddress: e.target.value })} />
                </div>
              ) : null}
            </>
          ) : null}
          <div>
            <label htmlFor="f-choosepasswordpage-58" className="sdg-label">{t("password.new")}</label>
            <input id="f-choosepasswordpage-58"
              className="sdg-input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              type="password"
              required
              autoComplete="new-password"
            />
          </div>
          <div>
            <label htmlFor="f-choosepasswordpage-69" className="sdg-label">{t("password.confirm")}</label>
            <input id="f-choosepasswordpage-69"
              className="sdg-input"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              type="password"
              required
              autoComplete="new-password"
            />
          </div>
          {error ? <div className="rounded-2xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">{error}</div> : null}
          <button className="sdg-btn-primary w-full" type="submit" disabled={busy || loading}>
            {t("password.submit")}
          </button>
        </form>
      </div>
    </div>
  );
}
