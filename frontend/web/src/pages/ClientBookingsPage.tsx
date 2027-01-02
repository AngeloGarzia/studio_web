import React from "react";
import { LoadMore, usePages } from "../components/LoadMore";
import { ProposalDetails, expectedProposal } from "../components/ProposalDetails";
import { api, readApiError, type ClientBooking, type DecisionDetails } from "../lib/api";
import { stayDay } from "../lib/money";
import { useLocale } from "../lib/locale";

function stayFinished(endDate: string) {
  return new Date(endDate).getTime() <= Date.now();
}

export function ClientBookingsPage() {
  const { locale, t } = useLocale();
  const [items, setItems] = React.useState<ClientBooking[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [maintenanceMode, setMaintenanceMode] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [reviewFor, setReviewFor] = React.useState<string | null>(null);
  const [rating, setRating] = React.useState("5");
  const [reviewBody, setReviewBody] = React.useState("");

  const pager = usePages();
  const { pages } = pager;
  const reload = React.useCallback(async () => {
    const data = await api.myBookings(pages.current);
    setItems(data);
  }, [pages]);

  React.useEffect(() => {
    reload().catch(() => setError(t("client.loadFail")));
    void api
      .publicSettings()
      .then((settings) => {
        setMaintenanceMode(Boolean(settings.maintenanceMode));
      })
      .catch(() => {
        setMaintenanceMode(false);
      });
  }, [reload, t]);

  const decide = async (id: string, d: DecisionDetails, extension: boolean, accept: boolean) => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const send = extension ? api.decideBookingExtension : api.decideBookingPrice;
      await send(id, accept, expectedProposal(d, extension));
      setNotice(t(extension ? (accept ? "extensionDecision.accepted" : "extensionDecision.refused") : accept ? "client.accepted" : "client.refused"));
      await reload();
    } catch (e) {
      const { code } = readApiError(e);
      const changed = code === "PROPOSAL_CHANGED";
      setError(t(changed ? "decision.changed" : code === "ESTABLISHMENT_ARCHIVED" ? "decision.archived" : "client.decideFail"));
      if (changed) await reload().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  };

  const open = (until?: string | null) => !until || new Date(until).getTime() > Date.now();
  const proposal = (id: string, d: DecisionDetails, extension: boolean) => (
    <div className="my-2">
      <p className="font-semibold text-slate-900">{t(extension ? "extensionDecision.title" : "priceDecision.title")}</p>
      <ProposalDetails d={d} extension={extension} />
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className="sdg-btn-primary" disabled={busy} onClick={() => void decide(id, d, extension, true)}>
          {t("client.accept")}
        </button>
        <button type="button" className="sdg-btn-soft" disabled={busy} onClick={() => void decide(id, d, extension, false)}>
          {t("client.refuse")}
        </button>
      </div>
    </div>
  );

  const sendReview = async (bookingId: string) => {
    setError(null);
    try {
      await api.createReview({ bookingId, rating: Number(rating), body: reviewBody.trim() });
      setNotice(t("client.reviewSent"));
      setReviewFor(null);
      setReviewBody("");
    } catch {
      setError(t("client.reviewFail"));
    }
  };

  const statusLabel = (status: ClientBooking["status"]) => {
    if (status === "PENDING" || status === "CONFIRMED" || status === "CANCELLED" || status === "EXPIRED") {
      return t(`client.status.${status}`);
    }
    return status;
  };

  return (
    <div className="sdg-container py-10">
      <h1 className="sdg-title">{t("client.title")}</h1>
      <p className="sdg-subtitle mt-2">{t("client.lead")}</p>
      {maintenanceMode ? (
        <div className="mt-4 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-950">
          {t("client.maintenance")}
        </div>
      ) : null}
      {notice ? <p className="mt-3 text-sm font-semibold text-emerald-800">{notice}</p> : null}
      {error ? <p className="mt-3 text-sm font-semibold text-rose-700">{error}</p> : null}

      <div className="sdg-card mt-6 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="min-w-full text-left text-sm">
            <thead className="border-b border-slate-200/70 bg-white/40">
              <tr>
                <th className="px-4 py-3 font-extrabold text-slate-800">{t("client.dates")}</th>
                <th className="px-4 py-3 font-extrabold text-slate-800">{t("client.status")}</th>
                <th className="px-4 py-3 font-extrabold text-slate-800">{t("client.message")}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((b) => {
                const badge =
                  b.status === "CONFIRMED"
                    ? "bg-rose-600 text-white"
                    : b.status === "PENDING"
                      ? "bg-sun-200 text-slate-900"
                      : "bg-slate-200 text-slate-800";
                return (
                  <tr key={b.id} className="border-b border-slate-200/60 last:border-b-0">
                    <td className="px-4 py-3">
                      {b.lodgingName ? <div className="font-semibold text-slate-900">{b.lodgingName}</div> : null}
                      {stayDay(b.startDate, locale)} → {stayDay(b.endDate, locale)}
                    </td>
                    <td className="px-4 py-3">
                      <span className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-extrabold ${badge}`}>{statusLabel(b.status)}</span>
                    </td>
                    <td className="px-4 py-3 text-slate-600">
                      <div>{b.notes ?? ""}</div>
                      {b.status === "PENDING" && b.priceProposalStatus === "PENDING" && b.proposedPriceCents != null && open(b.respondBy)
                        ? proposal(b.id, { ...b, expiresAt: b.respondBy }, false)
                        : null}
                      {b.status === "CONFIRMED" && b.extensionStatus === "PENDING" && open(b.extensionExpiresAt)
                        ? proposal(b.id, { ...b, expiresAt: b.extensionExpiresAt }, true)
                        : null}
                      {b.status === "CONFIRMED" ? (
                        <>
                          {" "}
                          <a className="font-semibold text-water-700 underline" href={api.bookingContractUrl(b.id)}>
                            {t("client.contract")}
                          </a>
                        </>
                      ) : null}
                      {b.status === "CONFIRMED" && stayFinished(b.endDate) ? (
                        <div className="mt-2">
                          {reviewFor === b.id ? (
                            <div className="space-y-2">
                              <label className="block text-sm font-semibold text-slate-700">
                                {t("client.rating")}
                                <select className="sdg-input mt-1" value={rating} onChange={(e) => setRating(e.target.value)}>
                                  <option value="5">5</option>
                                  <option value="4">4</option>
                                  <option value="3">3</option>
                                  <option value="2">2</option>
                                  <option value="1">1</option>
                                </select>
                              </label>
                              <textarea
                                className="sdg-input"
                                value={reviewBody}
                                onChange={(e) => setReviewBody(e.target.value)}
                                placeholder={t("client.reviewPlaceholder")}
                                aria-label={t("client.reviewPlaceholder")}
                              />
                              <button
                                type="button"
                                className="sdg-btn-primary"
                                disabled={!reviewBody.trim()}
                                onClick={() => void sendReview(b.id)}
                              >
                                {t("client.reviewSend")}
                              </button>
                            </div>
                          ) : (
                            <button type="button" className="sdg-btn-soft" onClick={() => setReviewFor(b.id)}>
                              {t("client.reviewLeave")}
                            </button>
                          )}
                        </div>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
              {items.length === 0 && (
                <tr>
                  <td colSpan={3} className="px-4 py-10 text-center text-sm text-slate-600">
                    {t("client.empty")}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
      <LoadMore pager={pager} counts={[items.length]} reload={reload} label={t("list.more")} errorLabel={t("client.loadFail")} />
      <button
        type="button"
        className="sdg-btn-soft mt-6"
        onClick={() =>
          void api
            .requestAccountDeletion()
            .then(() => setNotice(t("client.deleteSent")))
            .catch(() => setError(t("client.deleteFail")))
        }
      >
        {t("client.delete")}
      </button>
    </div>
  );
}
