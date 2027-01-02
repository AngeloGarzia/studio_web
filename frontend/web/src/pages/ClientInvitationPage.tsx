import React from "react";
import { useSearchParams } from "react-router-dom";
import { api, type ClientInvitationDetails } from "../lib/api";
import { useLocale } from "../lib/locale";

export function ClientInvitationPage() {
  const { t } = useLocale();
  const [params] = useSearchParams();
  const invitationId = params.get("invitation") ?? "";
  const token = params.get("token") ?? "";
  const [details, setDetails] = React.useState<ClientInvitationDetails | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [form, setForm] = React.useState({ firstName: "", lastName: "", phone: "" });

  React.useEffect(() => {
    if (!invitationId || !token) return;
    let cancelled = false;
    api.clientInvitationDetails(invitationId, token).then(
      (d) => {
        if (cancelled) return;
        setDetails(d);
        setForm({ firstName: d.firstName, lastName: d.lastName, phone: d.phone });
      },
      () => !cancelled && setError(t("invitation.unavailable"))
    );
    return () => {
      cancelled = true;
    };
  }, [invitationId, token, t]);

  const decide = async (accept: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const result = await api.decideClientInvitation(invitationId, token, accept, accept ? form : undefined);
      setNotice(t(result.status === "ACCEPTED" ? "invitation.accepted" : "invitation.refused"));
    } catch {
      setError(t("invitation.fail"));
    } finally {
      setBusy(false);
    }
  };

  const problem = !invitationId || !token ? t("invitation.invalid") : error;
  return (
    <div className="sdg-container py-10">
      <h1 className="sdg-title">{t("invitation.title")}</h1>
      <p className="sdg-subtitle mt-2">{t("invitation.lead")}</p>
      {details && !notice ? (
        <div className="mt-6 max-w-xl space-y-4">
          <p className="text-sm">
            {t("invitation.stay", { name: details.lodgingName, start: details.startDate, end: details.endDate })}
          </p>
          <p className="text-sm">{t("invitation.notHeld")}</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-sm">
              {t("invitation.firstName")}
              <input className="sdg-input mt-1 w-full" value={form.firstName} onChange={(e) => setForm({ ...form, firstName: e.target.value })} />
            </label>
            <label className="text-sm">
              {t("invitation.lastName")}
              <input className="sdg-input mt-1 w-full" value={form.lastName} onChange={(e) => setForm({ ...form, lastName: e.target.value })} />
            </label>
            <label className="text-sm">
              {t("invitation.phone")}
              <input className="sdg-input mt-1 w-full" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
            </label>
          </div>
          <div className="flex flex-wrap gap-3">
            <button type="button" className="sdg-btn-primary" disabled={busy} onClick={() => void decide(true)}>
              {t("client.accept")}
            </button>
            <button type="button" className="sdg-btn-soft" disabled={busy} onClick={() => void decide(false)}>
              {t("client.refuse")}
            </button>
          </div>
        </div>
      ) : !notice && !problem ? (
        <p className="mt-4 text-sm">{t("loading")}</p>
      ) : null}
      {notice ? <p role="status" className="mt-4 text-sm font-semibold text-emerald-800">{notice}</p> : null}
      {problem ? <p role="alert" className="mt-4 text-sm font-semibold text-rose-700">{problem}</p> : null}
    </div>
  );
}
