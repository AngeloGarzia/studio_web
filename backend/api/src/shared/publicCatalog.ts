import { resolveL2Commune } from "./communes.js";

/** Logement visible dans la vitrine : publié, ou en attente de retrait validé par l’admin. */
export const PUBLIC_PUBLICATION_STATUSES = ["PUBLISHED", "PENDING_WITHDRAWAL"] as const;

/** Publié et visible. La commune L2 est contrôlée ensuite via resolveL2Commune, pour ne pas masquer « sete ». */
export const PUBLIC_PUBLISHED_WHERE = {
  isVisible: true,
  archivedAt: null,
  publicationStatus: { in: [...PUBLIC_PUBLICATION_STATUSES] }
};

export function isL2PublicCity(city: string | null | undefined): boolean {
  return Boolean(resolveL2Commune(city));
}

export const PUBLIC_SEASONAL_WHERE = {
  ...PUBLIC_PUBLISHED_WHERE,
  rentalKind: "FURNISHED_TOURISM" as const
};

export const PUBLIC_MONTHLY_WHERE = {
  ...PUBLIC_PUBLISHED_WHERE,
  rentalKind: "UNFURNISHED_MONTHLY" as const
};

export const CALENDAR_STALE_MS = 30 * 24 * 60 * 60 * 1000;
/** Avis initial (compteur 1) puis 3 relances : masquage lorsque le compteur atteint 4. */
export const REMINDERS_BEFORE_HIDE = 4;
export const REMINDER_GAP_MS = 48 * 60 * 60 * 1000;
export const BOOKING_RESPONSE_MS = 24 * 60 * 60 * 1000;
export const BOOKING_REMIND_BEFORE_MS = 6 * 60 * 60 * 1000;

export function isPublicPublicationStatus(status: string | null | undefined): boolean {
  return status === "PUBLISHED" || status === "PENDING_WITHDRAWAL";
}
