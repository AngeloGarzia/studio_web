import { AppError } from "./http.js";

/** Plafond commun à l’aperçu tarifaire public et à la recherche par dates. */
export const MAX_STAY_NIGHTS = 366;

export function parseStayDate(value: string, invalidCode: "INVALID_START" | "INVALID_END"): Date {
  const ymd = value.slice(0, 10);
  const date = new Date(`${ymd}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== ymd) {
    throw new AppError(invalidCode, 400);
  }
  return date;
}

export function assertStayRange(start: Date, end: Date): number {
  if (end <= start) throw new AppError("INVALID_RANGE", 400);
  const nights = Math.round((end.getTime() - start.getTime()) / 86_400_000);
  if (nights > MAX_STAY_NIGHTS) throw new AppError("INVALID_RANGE", 400);
  return nights;
}
