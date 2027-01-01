/** Logement visible dans la vitrine : publié et marqué visible. */
export const PUBLIC_PUBLISHED_WHERE = {
  isVisible: true,
  publicationStatus: "PUBLISHED" as const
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
