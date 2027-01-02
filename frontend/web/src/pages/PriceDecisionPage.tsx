import React from "react";
import { useSearchParams } from "react-router-dom";
import { ProposalDetails, expectedProposal } from "../components/ProposalDetails";
import { api, readApiError, type DecisionDetails } from "../lib/api";
import { useLocale } from "../lib/locale";

export function PriceDecisionPage({ extension = false }: { extension?: boolean }) {
  const { t } = useLocale();
  const [params] = useSearchParams();
  const bookingId = params.get("booking") ?? "";
  const token = params.get("token") ?? "";
  const [notice, setNotice] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [details, setDetails] = React.useState<DecisionDetails | null>(null);
  const [unavailable, setUnavailable] = React.useState(false);

  React.useEffect(() => {
    if (!bookingId || !token) return;
    let cancelled = false;
    api.publicDecisionDetails(bookingId, token, extension ? "extension" : "price").then(
      (d) => !cancelled && setDetails(d),
      () => !cancelled && setUnavailable(true)
    );
    return () => {
      cancelled = true;
    };
  }, [bookingId, token, extension]);

  const decide = async (accept: boolean) => {
    if (!details) return;
    setBusy(true);
    setError(null);
    try {
      const send = extension ? api.decidePublicBookingExtension : api.decidePublicBookingPrice;
      await send(bookingId, token, accept, expectedProposal(details, extension));
      setNotice(t(extension ? (accept ? "extensionDecision.accepted" : "extensionDecision.refused") : accept ? "client.accepted" : "client.refused"));
    } catch (e) {
      setError(t(readApiError(e).code === "ESTABLISHMENT_ARCHIVED" ? "decision.archived" : "priceDecision.fail"));
    } finally {
      setBusy(false);
    }
  };

  const problem = !bookingId || !token ? t("priceDecision.invalid") : unavailable ? t("decision.unavailable") : error;
  return (
    <div className="sdg-container py-10">
      <h1 className="sdg-title">{t(extension ? "extensionDecision.title" : "priceDecision.title")}</h1>
      <p className="sdg-subtitle mt-2">{t(extension ? "extensionDecision.lead" : "priceDecision.lead")}</p>
      <div className="max-w-xl">{details ? <ProposalDetails d={details} extension={extension} /> : !problem ? <p className="mt-4 text-sm">{t("loading")}</p> : null}</div>
      {notice ? <p role="status" className="mt-4 text-sm font-semibold text-emerald-800">{notice}</p> : null}
      {problem ? <p role="alert" className="mt-4 text-sm font-semibold text-rose-700">{problem}</p> : null}
      {!notice && details ? (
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
