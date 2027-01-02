import React from "react";
import { readApiError } from "../lib/api";

type Feedback = { kind: "ok" | "error"; text: string } | null;

const MESSAGES: Record<string, string> = {
  ICAL_URL_REFUSED: "Saisissez un lien iCal Airbnb ou Booking valide, commençant par https://.",
  ICAL_DUPLICATE: "Ce calendrier est déjà ajouté.",
  ICAL_TOO_MANY: "Cinq calendriers au maximum par logement.",
  ICAL_UNAVAILABLE: "La synchronisation est réservée aux locations saisonnières actives.",
  ICAL_DISABLED: "La synchronisation iCal n’est pas encore ouverte.",
  ICAL_SNAPSHOT_CHANGED: "Les dates à libérer ont changé entre-temps. Vérifiez la nouvelle liste avant de confirmer.",
  ICAL_SYNC_FAILED: "La synchronisation a échoué.",
  RATE_LIMITED: "Trop de tentatives. Réessayez dans quelques minutes.",
  ALREADY_PUBLISHED: "Ce logement est déjà publié.",
  NOT_PUBLISHED: "Ce logement n’est pas publié.",
  LISTING_INCOMPLETE: "Fiche incomplète : une photo publiée, un prix et une description sont nécessaires.",
  IDENTITY_NOT_VERIFIED: "L’identité du propriétaire doit être vérifiée avant publication.",
  OWNER_NOT_CONTACTED: "Le masquage exige un contact préalable avec le propriétaire.",
  FORBIDDEN: "Vous n’avez pas les droits pour cette action.",
  NOT_FOUND: "Cet élément n’existe plus. Rechargez la page."
};

/** Même confirmation à la publication et quand un champ est vidé ensuite. */
export async function acknowledgingEmpty<T>(send: (acceptEmpty?: string[]) => Promise<T>, verb = "Enregistrer"): Promise<T> {
  try {
    return await send();
  } catch (e) {
    const err = e as { error?: string; message?: string; fields?: string[] };
    if (err?.error !== "LISTING_FIELDS_EMPTY" || !err.fields) throw e;
    if (!window.confirm(`${err.message}\n\n${verb} quand même ? Ces informations apparaîtront comme non renseignées.`)) throw e;
    return send(err.fields);
  }
}

export function adminActionError(e: unknown): string {
  const { code, message } = readApiError(e);
  const detail = MESSAGES[code] || (code && message !== code ? message : "") || (code ? `(${code})` : "Réessayez dans un instant.");
  return `L’action n’a pas abouti. ${detail}`;
}

/** Exécute une action admin avec confirmation éventuelle, erreur et succès visibles. */
export function useAdminAction(after?: () => Promise<unknown> | void) {
  const [feedback, setFeedback] = React.useState<Feedback>(null);
  const [busy, setBusy] = React.useState(false);
  const running = React.useRef(false);

  const run = async (action: () => Promise<unknown>, success: string, confirmText?: string) => {
    if (running.current) return;
    if (confirmText && !window.confirm(confirmText)) return;
    running.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      await action();
    } catch (e) {
      setFeedback({ kind: "error", text: adminActionError(e) });
      running.current = false;
      setBusy(false);
      return;
    }
    try {
      await after?.();
      setFeedback({ kind: "ok", text: success });
    } catch {
      setFeedback({ kind: "error", text: `${success} La liste n’a pas pu être actualisée, rechargez la page.` });
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  return { run, busy, feedback };
}

export function AdminFeedback({ feedback }: { feedback: Feedback }) {
  if (!feedback) return null;
  return feedback.kind === "error" ? (
    <p role="alert" className="mt-2 text-sm font-semibold text-rose-700">{feedback.text}</p>
  ) : (
    <p role="status" className="mt-2 text-sm font-semibold text-emerald-800">{feedback.text}</p>
  );
}
