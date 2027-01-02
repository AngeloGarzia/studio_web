import type { Prisma } from "@prisma/client";
import { parisTodayYmd } from "./parisDate.js";

/** T3 : gratuit en 2027. Les années antérieures n’ont pas d’abonnement. */
export const LAST_FREE_YEAR = 2027;
/** Les lignes de l’année suivante sont préparées à partir du 1er décembre. */
const PREPARE_FROM_MONTH = 12;

export const subscriptionYear = (now = new Date()) => Number(parisTodayYmd(now).slice(0, 4));
export const initialSubscriptionStatus = (year: number) => (year <= LAST_FREE_YEAR ? ("FREE" as const) : ("DUE" as const));

export function subscriptionYearsToPrepare(now: Date): number[] {
  const year = subscriptionYear(now);
  return Number(parisTodayYmd(now).slice(5, 7)) >= PREPARE_FROM_MONTH ? [year, year + 1] : [year];
}

export const CLEARED_UNPAID = { hiddenForUnpaid: false, unpaidRestoreStatus: null } as const;
export const UNPAID_OWNER: Prisma.EstablishmentOwnerWhereInput = { owner: { subscriptions: { some: { status: "HIDDEN" } } } };
