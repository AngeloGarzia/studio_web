import React from "react";
import { api, type ClientBooking } from "../lib/api";
import { useLocale } from "../lib/locale";

function stayFinished(endDate: string) {
  return new Date(endDate).getTime() <= Date.now();
}

export function ClientBookingsPage() {
  const { locale, t } = useLocale();
  const dateLocale = locale === "en" ? "en-GB" : "fr-FR";
  const [items, setItems] = React.useState<ClientBooking[]>([]);
  const [lodgingName, setLodgingName] = React.useState<string | null>(null);
  const [maintenanceMode, setMaintenanceMode] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [reviewFor, setReviewFor] = React.useState<string | null>(null);
  const [rating, setRating] = React.useState("5");
  const [reviewBody, setReviewBody] = React.useState("");

  const reload = React.useCallback(async () => {
    const data = await api.myBookings();
    setItems(data);
  }, []);

  React.useEffect(() => {
    void reload();
    void api
      .publicSettings()
      .then((settings) => {
        const name = settings.studioName.trim();
        setLodgingName(name || null);
        setMaintenanceMode(Boolean(settings.maintenanceMode));
      })
      .catch(() => {
        setLodgingName(null);
        setMaintenanceMode(false);
      });
  }, [reload]);

  const decide = async (id: string, accept: boolean) => {
    setError(null);
    try {
      await api.decideBookingPrice(id, accept);
      setNotice(accept ? t("client.accepted") : t("client.refused"));
      await reload();
    } catch {
      setError(t("client.decideFail"));
    }
  };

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
      {lodgingName ? <p className="mt-2 text-sm font-semibold text-water-800">{t("client.lodging", { name: lodgingName })}</p> : null}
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
                      {new Date(b.startDate).toLocaleDateString(dateLocale)} → {new Date(b.endDate).toLocaleDateString(dateLocale)}
                    </td>
                    <td className="px-4 py-3">
                      <span className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-extrabold ${badge}`}>{statusLabel(b.status)}</span>
                    </td>
                    <td className="px-4 py-3 text-slate-600">
                      <div>{b.notes ?? ""}</div>
                      {b.priceProposalStatus === "PENDING" && b.proposedPriceCents != null ? (
                        <div className="mt-2">
                          <p>{t("client.priceOffer", { amount: (b.proposedPriceCents / 100).toFixed(2) })}</p>
                          <div className="mt-2 flex flex-wrap gap-2">
                            <button type="button" className="sdg-btn-primary" onClick={() => void decide(b.id, true)}>
                              {t("client.accept")}
                            </button>
                            <button type="button" className="sdg-btn-soft" onClick={() => void decide(b.id, false)}>
                              {t("client.refuse")}
                            </button>
                          </div>
                        </div>
                      ) : null}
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
