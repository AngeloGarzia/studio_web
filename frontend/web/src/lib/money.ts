import type { Locale } from "./i18n";

/** Montant exact : les centimes sont affichés dès qu’il y en a. */
export function euros(cents: number, locale: Locale): string {
  const digits = cents % 100 === 0 ? 0 : 2;
  return (cents / 100).toLocaleString(locale === "en" ? "en-GB" : "fr-FR", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** Jour civil d’une date de séjour stockée à minuit UTC. */
export function stayDay(iso: string, locale: Locale): string {
  return new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString(locale === "en" ? "en-GB" : "fr-FR", {
    day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC"
  });
}
