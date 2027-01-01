import React from "react";
import { api } from "../../lib/api";

export function AdminCompliancePanel() {
  const [reviews, setReviews] = React.useState<Awaited<ReturnType<typeof api.adminPendingReviews>>>([]);
  const [listingReports, setListingReports] = React.useState<Awaited<ReturnType<typeof api.adminListingReports>>>([]);
  const [userReports, setUserReports] = React.useState<Awaited<ReturnType<typeof api.adminUserReports>>>([]);
  const [deletions, setDeletions] = React.useState<Awaited<ReturnType<typeof api.adminDeletionRequests>>>([]);
  const [error, setError] = React.useState<string | null>(null);

  const reload = React.useCallback(async () => {
    const [nextReviews, nextListings, nextUsers, nextDeletions] = await Promise.all([
      api.adminPendingReviews(),
      api.adminListingReports(),
      api.adminUserReports(),
      api.adminDeletionRequests()
    ]);
    setReviews(nextReviews);
    setListingReports(nextListings);
    setUserReports(nextUsers);
    setDeletions(nextDeletions);
  }, []);

  React.useEffect(() => {
    void reload().catch(() => setError("Les signalements n’ont pas pu être chargés."));
  }, [reload]);

  return (
    <section className="sdg-card mt-6 p-4">
      <h2 className="text-lg font-extrabold text-slate-900">Modération</h2>
      <p className="mt-1 text-sm text-slate-600">Avis, signalements et demandes de suppression de compte.</p>
      {error ? <p className="mt-2 text-sm font-semibold text-rose-700">{error}</p> : null}

      <h3 className="mt-4 text-sm font-bold text-slate-800">Avis en attente</h3>
      {reviews.length === 0 ? <p className="mt-1 text-sm text-slate-600">Aucun avis en attente.</p> : null}
      <ul className="mt-2 space-y-2">
        {reviews.map((review) => (
          <li key={review.id} className="rounded-xl border border-slate-200 p-3 text-sm">
            <p>
              {review.establishment.name} · {review.author.email} · {review.rating}/5
            </p>
            <p className="mt-1 text-slate-700">{review.body}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                className="sdg-btn-primary"
                onClick={() => void api.adminModerateReview(review.id, "PUBLISHED").then(reload)}
              >
                Publier
              </button>
              <button
                type="button"
                className="sdg-btn-soft"
                onClick={() => void api.adminModerateReview(review.id, "REJECTED").then(reload)}
              >
                Refuser
              </button>
            </div>
          </li>
        ))}
      </ul>

      <h3 className="mt-4 text-sm font-bold text-slate-800">Annonces signalées</h3>
      {listingReports.length === 0 ? <p className="mt-1 text-sm text-slate-600">Aucun signalement d’annonce.</p> : null}
      <ul className="mt-2 space-y-2">
        {listingReports.map((report) => (
          <li key={report.id} className="rounded-xl border border-slate-200 p-3 text-sm">
            <p>
              {report.establishment.name} · {report.reason}
            </p>
            <p className="mt-1 text-slate-600">
              {report.ownerContactedAt ? "Propriétaire contacté." : "Contactez d’abord le propriétaire."}
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                className="sdg-btn-soft"
                onClick={() => void api.adminMarkListingContacted(report.id).then(reload)}
              >
                Marquer le propriétaire comme contacté
              </button>
              <button
                type="button"
                className="sdg-btn-danger"
                onClick={() => void api.adminHideReportedListing(report.id).then(reload).catch(() => setError("Le masquage exige un contact préalable."))}
              >
                Masquer l’annonce
              </button>
            </div>
          </li>
        ))}
      </ul>

      <h3 className="mt-4 text-sm font-bold text-slate-800">Locataires signalés</h3>
      {userReports.length === 0 ? <p className="mt-1 text-sm text-slate-600">Aucun signalement de locataire.</p> : null}
      <ul className="mt-2 space-y-2">
        {userReports.map((report) => (
          <li key={report.id} className="rounded-xl border border-slate-200 p-3 text-sm">
            <p>
              {report.reported.profileName ?? report.reported.email} · {report.reason}
            </p>
            <button
              type="button"
              className="sdg-btn-danger mt-2"
              disabled={Boolean(report.reported.blockedAt)}
              onClick={() => void api.adminBlockUser(report.reported.id).then(reload)}
            >
              {report.reported.blockedAt ? "Compte bloqué" : "Bloquer le compte"}
            </button>
          </li>
        ))}
      </ul>

      <h3 className="mt-4 text-sm font-bold text-slate-800">Suppressions de compte</h3>
      {deletions.length === 0 ? <p className="mt-1 text-sm text-slate-600">Aucune demande de suppression.</p> : null}
      <ul className="mt-2 space-y-2">
        {deletions.map((row) => (
          <li key={row.id} className="rounded-xl border border-slate-200 p-3 text-sm">
            <p>{row.profileName ?? row.email}</p>
            <button
              type="button"
              className="sdg-btn-danger mt-2"
              onClick={() => void api.adminCompleteDeletion(row.id).then(reload)}
            >
              Anonymiser le compte
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
