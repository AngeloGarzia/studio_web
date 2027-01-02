import { IcalConflicts } from "../../components/IcalPanel";
import React from "react";
import { LoadMore, usePages } from "../../components/LoadMore";
import { AdminFeedback, useAdminAction } from "../../components/AdminAction";
import { api } from "../../lib/api";

export function AdminCompliancePanel() {
  const [reviews, setReviews] = React.useState<Awaited<ReturnType<typeof api.adminPendingReviews>>>([]);
  const [listingReports, setListingReports] = React.useState<Awaited<ReturnType<typeof api.adminListingReports>>>([]);
  const [userReports, setUserReports] = React.useState<Awaited<ReturnType<typeof api.adminUserReports>>>([]);
  const [deletions, setDeletions] = React.useState<Awaited<ReturnType<typeof api.adminDeletionRequests>>>([]);
  const [mailFailures, setMailFailures] = React.useState<Awaited<ReturnType<typeof api.adminMailFailures>>>([]);
  const [error, setError] = React.useState<string | null>(null);

  const [unverified, setUnverified] = React.useState<Awaited<ReturnType<typeof api.adminUnverifiedListings>>>([]);
  const [storage, setStorage] = React.useState<Awaited<ReturnType<typeof api.adminStorageFailures>>>([]);
  const [conflicts, setConflicts] = React.useState<Awaited<ReturnType<typeof api.adminIcalConflicts>>>([]);
  const pager = usePages();
  const { pages } = pager;

  const reload = React.useCallback(async () => {
    const [nextReviews, nextListings, nextUsers, nextDeletions] = await Promise.all([
      api.adminPendingReviews(pages.current),
      api.adminListingReports(),
      api.adminUserReports(),
      api.adminDeletionRequests()
    ]);
    setReviews(nextReviews);
    setListingReports(nextListings);
    setUserReports(nextUsers);
    setDeletions(nextDeletions);
    setMailFailures(await api.adminMailFailures().catch(() => []));
    const [nextUnverified, nextStorage] = await Promise.all([
      api.adminUnverifiedListings().catch(() => []),
      api.adminStorageFailures().catch(() => [])
    ]);
    setUnverified(nextUnverified);
    setStorage(nextStorage);
    setConflicts(await api.adminIcalConflicts().catch(() => []));
  }, [pages]);

  React.useEffect(() => {
    void reload().catch(() => setError("Les signalements n’ont pas pu être chargés."));
  }, [reload]);

  const action = useAdminAction(reload);

  return (
    <section className="sdg-card mt-6 p-4">
      <h2 className="text-lg font-extrabold text-slate-900">Modération</h2>
      <p className="mt-1 text-sm text-slate-600">Avis, signalements et demandes de suppression de compte.</p>
      {error ? <p role="alert" className="mt-2 text-sm font-semibold text-rose-700">{error}</p> : null}
      <AdminFeedback feedback={action.feedback} />

      {mailFailures.length > 0 ? (
        <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">
          <h3 className="font-bold">E-mails non distribués après plusieurs essais</h3>
          <ul className="mt-1 space-y-1">
            {mailFailures.map((m) => (
              <li key={m.id}>{new Date(m.createdAt).toLocaleString("fr-FR")} · {m.toEmail} · {m.subject} ({m.lastError})</li>
            ))}
          </ul>
        </div>
      ) : null}

      <IcalConflicts conflicts={conflicts} showLodging />

      {storage.length > 0 ? (
        <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">
          <h3 className="font-bold">Fichiers non supprimés du stockage</h3>
          <ul className="mt-1 space-y-1 break-all">
            {storage.map((s) => (
              <li key={s.id}>{new Date(s.createdAt).toLocaleString("fr-FR")} · {s.key} ({s.lastError})</li>
            ))}
          </ul>
        </div>
      ) : null}

      {unverified.length > 0 ? (
        <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
          <h3 className="font-bold">Logements masqués : identité du propriétaire à vérifier</h3>
          <ul className="mt-2 space-y-2">
            {unverified.map((row) => (
              <li key={row.id}>
                <p className="font-semibold">{row.name}</p>
                {row.owners.length === 0 ? <p>Aucun propriétaire rattaché.</p> : null}
                {row.owners.map((o) => (
                  <div key={o.id} className="mt-1 flex flex-wrap items-center gap-2">
                    <span>{o.firstName} {o.lastName} · {o.email || "sans e-mail"}{o.phone ? ` · ${o.phone}` : ""}</span>
                    <button
                      type="button"
                      className="sdg-btn-primary"
                      disabled={action.busy}
                      onClick={() => void action.run(() => api.adminVerifyOwnerIdentity(o.id), "Identité vérifiée, logements remis en ligne.", "Confirmez-vous avoir vérifié l’identité de ce propriétaire ? Ses logements masqués pour ce motif seront remis en ligne.")}
                    >
                      Valider l’identité
                    </button>
                  </div>
                ))}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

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
                disabled={action.busy}
                onClick={() => void action.run(() => api.adminModerateReview(review.id, "PUBLISHED"), "Avis publié.")}
              >
                Publier
              </button>
              <button
                type="button"
                className="sdg-btn-soft"
                disabled={action.busy}
                onClick={() => void action.run(() => api.adminModerateReview(review.id, "REJECTED"), "Avis refusé.", "Refuser cet avis ? Il ne sera pas publié.")}
              >
                Refuser
              </button>
            </div>
          </li>
        ))}
      </ul>
      <LoadMore pager={pager} counts={[reviews.length]} reload={reload} />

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
                disabled={action.busy}
                onClick={() => void action.run(() => api.adminMarkListingContacted(report.id), "Contact enregistré.")}
              >
                Marquer le propriétaire comme contacté
              </button>
              <button
                type="button"
                className="sdg-btn-danger"
                disabled={action.busy}
                onClick={() => void action.run(() => api.adminHideReportedListing(report.id), "Annonce masquée.", "Masquer cette annonce du catalogue public ?")}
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
              disabled={action.busy || Boolean(report.reported.blockedAt)}
              onClick={() => void action.run(() => api.adminBlockUser(report.reported.id), "Compte bloqué.", "Bloquer ce compte ? Cette personne ne pourra plus se connecter.")}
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
              disabled={action.busy}
              onClick={() => void action.run(() => api.adminCompleteDeletion(row.id), "Compte anonymisé.", "Anonymiser définitivement ce compte et ses données ? Cette action est irréversible.")}
            >
              Anonymiser le compte
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
