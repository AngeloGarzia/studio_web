import React from "react";
import { api, apiUrl, type IcalConflict, type IcalOverview, type IcalRelease } from "../lib/api";
import { stayDay } from "../lib/money";
import { AdminFeedback, useAdminAction } from "./AdminAction";

const ERRORS: Record<string, string> = {
  ICAL_TIMEOUT: "la plateforme n’a pas répondu à temps.",
  ICAL_TOO_LARGE: "le calendrier est trop volumineux.",
  ICAL_INVALID: "le contenu reçu n’est pas un calendrier iCal valide.",
  ICAL_HTTP: "la plateforme a refusé l’accès. Vérifiez le lien.",
  ICAL_FORBIDDEN_ADDRESS: "l’adresse du serveur est refusée.",
  ICAL_UNREACHABLE: "la plateforme est injoignable.",
  ICAL_TRUNCATED: "le calendrier reçu est incomplet.",
  ICAL_URL_UNREADABLE: "le lien enregistré est illisible. Supprimez ce calendrier puis ajoutez-le de nouveau.",
  ICAL_SUSPICIOUS: "la plupart des nuits occupées à venir ont disparu du calendrier distant."
};
const WARNINGS: Record<string, string> = {
  ICAL_RRULE_PARTIAL: "Une répétition de dates n’a pas pu être lue en entier. Vérifiez votre calendrier.",
  ICAL_OTHER_LODGING: "Ce calendrier semble concerner un autre logement. Vérifiez le lien. En attendant, mettez votre calendrier à jour vous-même.",
  ICAL_SPAN_CAPPED: "Une période de plus d’un an a été limitée à un an."
};
const when = (iso: string) => new Date(iso).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });
const span = (a: string, b: string) => `du ${stayDay(a, "fr")} au ${stayDay(b, "fr")}`;

export function IcalConflicts({ conflicts, showLodging = false }: { conflicts: IcalConflict[]; showLodging?: boolean }) {
  if (!conflicts.length) return null;
  return (
    <div role="alert" className="mt-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">
      <h3 className="font-bold">Conflits de calendrier</h3>
      <ul className="mt-1 space-y-1">
        {conflicts.map((c) => (
          <li key={c.id}>
            {showLodging ? `${c.lodgingName} · ` : ""}Réservation confirmée {span(c.bookingStart, c.bookingEnd)}, chevauchée par {c.provider} {span(c.startDate, c.endDate)}.
          </li>
        ))}
      </ul>
      <p className="mt-1">Aucune réservation n’a été annulée. Vérifiez les deux calendriers.</p>
    </div>
  );
}

export function IcalReleaseRanges({ release }: { release: IcalRelease }) {
  const hidden = release.rangesTotal - release.ranges.length;
  return (
    <div className="mt-2 text-slate-800">
      <p className="font-semibold">{release.nights} nuit{release.nights > 1 ? "s" : ""} à libérer :</p>
      {release.cumulativeNights > release.nights ? (
        <p>Disparition cumulée : {release.cumulativeNights} nuits depuis la base de référence du calendrier.</p>
      ) : null}
      <ul className="list-disc pl-5">
        {release.ranges.map((x, i) => <li key={`${x.startDate}-${i}`}>{span(x.startDate, x.endDate)}</li>)}
      </ul>
      {hidden > 0 ? (
        <p>… et {hidden} autres périodes — {release.nights} nuits en {release.rangesTotal} périodes au total.</p>
      ) : null}
    </div>
  );
}

export function IcalPanel({ onChanged }: { onChanged?: () => Promise<unknown> }) {
  const [data, setData] = React.useState<IcalOverview | null>(null);
  const [url, setUrl] = React.useState("");
  const [exportUrl, setExportUrl] = React.useState("");
  const [loadFailed, setLoadFailed] = React.useState(false);

  const load = React.useCallback(async () => {
    const next = await api.adminIcal();
    setData(Array.isArray(next?.feeds) ? next : null);
    setLoadFailed(false);
  }, []);
  React.useEffect(() => {
    void load().catch(() => setLoadFailed(true));
  }, [load]);
  const action = useAdminAction(async () => {
    await load();
    await onChanged?.();
  });

  const checked = async (r: { lastError: string | null }) => {
    if (r.lastError && !WARNINGS[r.lastError]) {
      await load();
      throw { error: "ICAL_SYNC_FAILED" };
    }
  };
  // Fermé aux propriétaires : le panneau ne paraît que s’il existe déjà quelque
  // chose à gérer, et alors en mode restreint (ni ajout, ni synchro, ni création).
  const restricted = data?.enabled === false;
  const hasExisting = Boolean(data && (data.feeds.length || data.exportCreatedAt || data.conflicts.length));
  if (!loadFailed && (!data || (restricted && !hasExisting))) return null;

  return (
    <section className="sdg-card mt-6 p-4 md:p-5">
      <h2 className="text-sm font-extrabold tracking-tight text-slate-900">Synchronisation Airbnb et Booking (iCal)</h2>
      {loadFailed ? <p role="alert" className="mt-2 text-sm text-rose-700">La synchronisation n’a pas pu être chargée.</p> : null}
      {data?.trial ? <p className="mt-2 text-sm font-semibold text-amber-900">Mode essai : cet outil reste fermé aux propriétaires jusqu’à son activation sur le serveur (ICAL_ENABLED).</p> : null}
      {restricted ? <p className="mt-2 text-sm font-semibold text-amber-900">La synchronisation iCal n’est pas encore ouverte à l’ajout de calendriers. Vos calendriers et votre lien d’export existants continuent de fonctionner : vous pouvez confirmer une libération de dates, supprimer un calendrier ou révoquer le lien.</p> : null}
      <AdminFeedback feedback={action.feedback} />
      <IcalConflicts conflicts={data?.conflicts ?? []} />

      <h3 className="mt-3 text-sm font-bold text-slate-800">Importer des dates occupées</h3>
      {restricted ? null : (
        <>
      <p className="mt-1 text-sm text-slate-600">Collez le lien d’export iCal fourni par Airbnb ou Booking. Il est relu environ toutes les heures. Une synchronisation réussie qui contient des dates à venir vaut mise à jour de votre calendrier. Si le calendrier distant est vide, continuez à mettre le vôtre à jour.</p>
      <form
        className="mt-2 flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void action.run(async () => {
            const added = await api.adminAddIcalFeed(url.trim());
            setUrl("");
            await checked(added);
          }, "Calendrier ajouté.");
        }}
      >
        <input className="sdg-input min-w-0 flex-1" type="url" required aria-label="Lien iCal Airbnb ou Booking" placeholder="https://www.airbnb.fr/calendar/ical/…" value={url} onChange={(e) => setUrl(e.target.value)} />
        <button className="sdg-btn-primary" type="submit" disabled={action.busy || !url.trim()}>Ajouter</button>
      </form>
        </>
      )}
      <ul className="mt-3 space-y-2">
        {(data?.feeds ?? []).map((f) => {
          const release = f.release;
          return (
          <li key={f.id} className="rounded-xl border border-slate-200 p-3 text-sm">
            <p className="font-semibold">{f.provider} · {f.blocks} période{f.blocks > 1 ? "s" : ""} bloquée{f.blocks > 1 ? "s" : ""}</p>
            <p className="text-slate-600">{f.lastSyncAt ? `Dernière synchronisation : ${when(f.lastSyncAt)}` : "Aucune synchronisation réussie."}</p>
            {f.lastError && WARNINGS[f.lastError] ? (
              <p role="alert" className="mt-1 font-semibold text-amber-900">{WARNINGS[f.lastError]}</p>
            ) : f.lastError ? (
              <p role="alert" className="mt-1 font-semibold text-rose-700">
                Échec de la synchronisation{f.lastAttemptAt ? ` du ${when(f.lastAttemptAt)}` : ""} : {ERRORS[f.lastError] ?? "erreur inconnue."} {f.lastSyncAt ? "Les dates déjà importées restent bloquées." : "Aucune date n’a été importée."}
              </p>
            ) : null}
            {release ? <IcalReleaseRanges release={release} /> : null}
            <div className="mt-2 flex flex-wrap gap-2">
              {restricted ? null : (
                <button type="button" className="sdg-btn-soft" disabled={action.busy} onClick={() => void action.run(async () => checked(await api.adminSyncIcalFeed(f.id)), "Calendrier synchronisé.")}>Synchroniser maintenant</button>
              )}
              {release ? (
                <button type="button" className="sdg-btn-soft" disabled={action.busy} onClick={() => void action.run(async () => {
                  try {
                    await checked(await api.adminSyncIcalFeed(f.id, release.id));
                  } catch (e) {
                    if ((e as { error?: string })?.error === "ICAL_SNAPSHOT_CHANGED") await load();
                    throw e;
                  }
                }, "Dates libérées.", `Avez-vous vérifié que ces dates sont bien libres sur ${f.provider} ? Elles redeviendront réservables.`)}>Confirmer la libération des dates</button>
              ) : null}
              <button type="button" className="sdg-btn-danger" disabled={action.busy} onClick={() => void action.run(() => api.adminRemoveIcalFeed(f.id), "Calendrier supprimé.", "Supprimer ce calendrier ? Les dates qu’il bloque seront libérées.")}>Supprimer</button>
            </div>
          </li>
          );
        })}
      </ul>

      <h3 className="mt-4 text-sm font-bold text-slate-800">Exporter vos réservations confirmées et vos blocages</h3>
      <p className="mt-1 text-sm text-slate-600">Ce lien ne contient que les dates des réservations confirmées et de vos blocages manuels, sans motif ni information sur vos locataires. Les dates importées d’une autre plateforme ne sont pas réexportées.</p>
      {data?.exportCreatedAt ? <p className="mt-1 text-sm text-slate-700">Lien actif depuis le {when(data.exportCreatedAt)}.</p> : null}
      {exportUrl ? (
        <div className="mt-2">
          <input className="sdg-input" readOnly aria-label="Lien d’export iCal" value={exportUrl} onFocus={(e) => e.target.select()} />
          <p className="mt-1 text-xs text-slate-600">Copiez ce lien maintenant : il ne sera plus affiché.</p>
        </div>
      ) : null}
      <div className="mt-2 flex flex-wrap gap-2">
        {restricted ? null : (
          <button type="button" className="sdg-btn-soft" disabled={action.busy} onClick={() => void action.run(async () => {
            const { path } = await api.adminCreateIcalExport();
            setExportUrl(new URL(apiUrl(path), window.location.origin).toString());
          }, "Lien d’export créé.", data?.exportCreatedAt ? "Remplacer le lien ? L’ancien cessera de fonctionner." : undefined)}>
            {data?.exportCreatedAt ? "Créer un nouveau lien" : "Créer un lien d’export"}
          </button>
        )}
        {data?.exportCreatedAt ? (
          <button type="button" className="sdg-btn-danger" disabled={action.busy} onClick={() => void action.run(async () => {
            await api.adminRevokeIcalExport();
            setExportUrl("");
          }, "Lien révoqué.", "Révoquer ce lien ? Les plateformes ne recevront plus vos dates.")}>Révoquer le lien</button>
        ) : null}
      </div>
    </section>
  );
}
