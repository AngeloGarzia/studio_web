import { IcalConflicts, IcalReleaseRanges } from "../../components/IcalPanel";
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

  const [unverified, setUnverified] = React.useState<Awaited<ReturnType<typeof api.adminUnverifiedListings>>>([]);
  const [storage, setStorage] = React.useState<Awaited<ReturnType<typeof api.adminStorageFailures>>>([]);
  const [conflicts, setConflicts] = React.useState<Awaited<ReturnType<typeof api.adminIcalConflicts>>>([]);
  const [held, setHeld] = React.useState<Awaited<ReturnType<typeof api.adminIcalHeld>>>([]);
  const [reminders, setReminders] = React.useState<Awaited<ReturnType<typeof api.adminSubscriptionReminders>> | null>(null);
  const [failed, setFailed] = React.useState<string[]>([]);
  const pager = usePages();
  const { pages } = pager;
  const mailPager = usePages();
  const hiddenPager = usePages();
  const mailPages = mailPager.pages;
  const hiddenPages = hiddenPager.pages;

  const reload = React.useCallback(async () => {
    const errors: string[] = [];
    // Une section en échec est signalée : elle ne passe jamais pour une liste vide.
    const section = async <T,>(label: string, load: Promise<T>, set: (v: T) => void) => {
      try {
        set(await load);
      } catch {
        errors.push(label);
      }
    };
    await Promise.all([
      section("Les avis en attente n’ont pas pu être chargés.", api.adminPendingReviews(pages.current), setReviews),
      section("Les signalements d’annonces n’ont pas pu être chargés.", api.adminListingReports(), setListingReports),
      section("Les signalements de locataires n’ont pas pu être chargés.", api.adminUserReports(), setUserReports),
      section("Les demandes de suppression n’ont pas pu être chargées.", api.adminDeletionRequests(), setDeletions),
      section("Les e-mails en attente ou en échec n’ont pas pu être chargés.", api.adminMailFailures(mailPages.current), setMailFailures),
      section("Les logements masqués n’ont pas pu être chargés.", api.adminUnverifiedListings(hiddenPages.current), setUnverified),
      section("Les échecs de stockage n’ont pas pu être chargés.", api.adminStorageFailures(), setStorage),
      section("Les conflits de calendrier n’ont pas pu être chargés.", api.adminIcalConflicts(), setConflicts),
      section("Les suspensions iCal n’ont pas pu être chargées.", api.adminIcalHeld(), setHeld),
      section("L’état des relances d’abonnement n’a pas pu être chargé.", api.adminSubscriptionReminders(), setReminders)
    ]);
    setFailed(errors);
  }, [pages, mailPages, hiddenPages]);

  React.useEffect(() => {
    void reload();
  }, [reload]);

  const action = useAdminAction(reload);

  return (
    <section className="sdg-card mt-6 p-4">
      <h2 className="text-lg font-extrabold text-slate-900">Modération</h2>
      <p className="mt-1 text-sm text-slate-600">Avis, signalements et demandes de suppression de compte.</p>
      {failed.length > 0 ? (
        <div className="mt-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">
          <div role="alert">{failed.map((f) => <p key={f}>{f}</p>)}</div>
          <button type="button" className="sdg-btn-soft mt-2" onClick={() => void reload()}>Réessayer</button>
        </div>
      ) : null}
      <AdminFeedback feedback={action.feedback} />
      {reminders?.active === false ? (
        <p className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
          Les relances d’abonnement sont suspendues : le montant annuel ou le moyen de règlement n’est pas défini. Aucune relance ne sera envoyée d’ici là.
        </p>
      ) : null}

      {mailFailures.length > 0 ? (
        <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">
          <h3 className="font-bold">E-mails non distribués</h3>
          <ul className="mt-1 space-y-1">
            {mailFailures.map((m) => (
              <li key={m.id}>{new Date(m.createdAt).toLocaleString("fr-FR")} · {m.toEmail || "sans adresse"} · {m.subject} · {m.status === "PENDING" || m.status === "HELD" ? "en attente de nouvel essai" : "abandonné"} ({m.lastError || "envoi interrompu"})</li>
            ))}
          </ul>
          <LoadMore pager={mailPager} counts={[mailFailures.length]} reload={reload} />
        </div>
      ) : null}

      <IcalConflicts conflicts={conflicts} showLodging />

      {held.length > 0 ? (
        <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
          <h3 className="font-bold">Suspensions iCal</h3>
          <p className="mt-1">Synchronisations suspendues par le garde-fou, tous logements confondus. Les dates restent bloquées tant que la libération n’est pas confirmée.</p>
          <ul className="mt-2 space-y-3">
            {held.map((f) => (
              <li key={f.id} className="rounded-xl border border-amber-200 bg-white/60 p-3">
                <p className="font-semibold">{f.lodgingName} · {f.provider}</p>
                {f.heldSince ? <p>Suspendue depuis le {new Date(f.heldSince).toLocaleString("fr-FR")}.</p> : null}
                {f.release ? <IcalReleaseRanges release={f.release} /> : null}
                {f.release ? (
                  <button
                    type="button"
                    className="sdg-btn-primary mt-2"
                    disabled={action.busy}
                    onClick={() => void action.run(async () => {
                      try {
                        await api.adminResolveIcalHeld(f.id, f.release!.id);
                      } catch (e) {
                        if ((e as { error?: string })?.error === "ICAL_SNAPSHOT_CHANGED") await reload();
                        throw e;
                      }
                    }, "Dates libérées.", `Confirmer la libération des dates ${f.provider} de « ${f.lodgingName} » ? Elles redeviendront réservables.`)}
                  >
                    Confirmer la libération
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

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
                      onClick={() => void action.run(() => api.adminVerifyOwnerIdentity(o.id), "Identité vérifiée. Les logements retrouvent leur état d’origine, sauf abonnement impayé.", "Confirmez-vous avoir vérifié l’identité de ce propriétaire ? Ses logements masqués pour ce motif retrouveront leur état d’origine.")}
                    >
                      Valider l’identité
                    </button>
                  </div>
                ))}
              </li>
            ))}
          </ul>
          <LoadMore pager={hiddenPager} counts={[unverified.length]} reload={reload} />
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
