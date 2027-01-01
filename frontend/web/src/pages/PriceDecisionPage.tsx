import React from "react";
import { useSearchParams } from "react-router-dom";
import { api } from "../lib/api";
import { useLocale } from "../lib/locale";

export function PriceDecisionPage({ extension = false }: { extension?: boolean }) {
  const { t } = useLocale();
  const [params] = useSearchParams();
  const bookingId = params.get("booking") ?? "";
  const token = params.get("token") ?? "";
  const [notice, setNotice] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const decide = async (accept: boolean) => {
    if (!bookingId || !token) {
      setError(t("priceDecision.invalid"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await (extension ? api.decidePublicBookingExtension(bookingId, token, accept) : api.decidePublicBookingPrice(bookingId, token, accept));
      setNotice(accept ? t("client.accepted") : t("client.refused"));
    } catch {
      setError(t("priceDecision.fail"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="sdg-container py-10">
      <h1 className="sdg-title">{t(extension ? "extensionDecision.title" : "priceDecision.title")}</h1>
      <p className="sdg-subtitle mt-2">{t(extension ? "extensionDecision.lead" : "priceDecision.lead")}</p>
      {notice ? <p className="mt-4 text-sm font-semibold text-emerald-800">{notice}</p> : null}
      {error ? <p className="mt-4 text-sm font-semibold text-rose-700">{error}</p> : null}
      {!notice ? (
        <div className="mt-6 flex flex-wrap gap-3">
          <button type="button" className="sdg-btn-primary" disabled={busy} onClick={() => void decide(true)}>
            {t("client.accept")}
          </button>
          <button type="button" className="sdg-btn-soft" disabled={busy} onClick={() => void decide(false)}>
            {t("client.refuse")}
          </button>
        </div>
      ) : null}
    </div>
  );
}
