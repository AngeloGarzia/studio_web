import { L2_COMMUNES } from "./communes.js";

/** Logement visible dans la vitrine : publié, ou en attente de retrait validé par l’admin. */
export const PUBLIC_PUBLICATION_STATUSES = ["PUBLISHED", "PENDING_WITHDRAWAL"] as const;

/** Commune renseignée et dans la liste L2. Un publié hors périmètre n’apparaît plus. */
export const PUBLIC_L2_CITY_WHERE = {
  settings: { city: { in: [...L2_COMMUNES] } }
};

export const PUBLIC_PUBLISHED_WHERE = {
  isVisible: true,
  publicationStatus: { in: [...PUBLIC_PUBLICATION_STATUSES] },
  ...PUBLIC_L2_CITY_WHERE
};

export const PUBLIC_SEASONAL_WHERE = {
  ...PUBLIC_PUBLISHED_WHERE,
  rentalKind: "FURNISHED_TOURISM" as const
};

export const PUBLIC_MONTHLY_WHERE = {
  ...PUBLIC_PUBLISHED_WHERE,
  rentalKind: "UNFURNISHED_MONTHLY" as const
};

export const CALENDAR_STALE_MS = 30 * 24 * 60 * 60 * 1000;
export const REMINDER_GAP_MS = 48 * 60 * 60 * 1000;
export const BOOKING_RESPONSE_MS = 24 * 60 * 60 * 1000;
export const BOOKING_REMIND_BEFORE_MS = 6 * 60 * 60 * 1000;

export function isPublicPublicationStatus(status: string | null | undefined): boolean {
  return status === "PUBLISHED" || status === "PENDING_WITHDRAWAL";
}
