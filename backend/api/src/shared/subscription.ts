import type { Prisma } from "@prisma/client";
import { getEnv } from "../config/env.js";
import { parisTodayYmd } from "./parisDate.js";
import { isPublicPublicationStatus, PUBLIC_PUBLICATION_STATUSES } from "./publicCatalog.js";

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

/** Montant et moyen de règlement : tant que l’un manque, aucune relance. */
export function subscriptionTerms() {
  const env = getEnv();
  return env.SUBSCRIPTION_AMOUNT_CENTS && env.SUBSCRIPTION_PAYMENT_METHOD
    ? { amountCents: env.SUBSCRIPTION_AMOUNT_CENTS, paymentMethod: env.SUBSCRIPTION_PAYMENT_METHOD }
    : null;
}

export type RestorableState = {
  publicationStatus: string;
  identityRestoreStatus: string | null;
  unpaidRestoreStatus: string | null;
  archivedStatus: string | null;
};

/** Un rétablissement automatique vers un état public est attendu, sans nouvelle validation. */
export function restorable(e: RestorableState): boolean {
  return isPublicPublicationStatus(e.identityRestoreStatus) || isPublicPublicationStatus(e.unpaidRestoreStatus) || isPublicPublicationStatus(e.archivedStatus);
}

/** Publié, ou appelé à le redevenir sans repasser par la publication. */
export function effectivePublic(e: RestorableState): boolean {
  return isPublicPublicationStatus(e.publicationStatus) || restorable(e);
}

export const CLEARED_UNPAID = { hiddenForUnpaid: false, unpaidRestoreStatus: null } as const;
export const UNPAID_OWNER: Prisma.EstablishmentOwnerWhereInput = { owner: { subscriptions: { some: { status: "HIDDEN" } } } };
const VERIFIED = { owner: { identityVerifiedAt: { not: null } } };

/** Masque en une requête par état d’origine, en mémorisant statut et visibilité. */
export async function hideRestorable(tx: Prisma.TransactionClient, where: Prisma.EstablishmentWhereInput, cause: "unpaid" | "identity") {
  for (const status of PUBLIC_PUBLICATION_STATUSES) {
    for (const visible of [true, false]) {
      await tx.establishment.updateMany({
        where: { AND: [where, { archivedAt: null, publicationStatus: status, isVisible: visible }] },
        data: {
          publicationStatus: "HIDDEN",
          isVisible: false,
          restoreVisible: visible,
          ...(cause === "unpaid" ? { hiddenForUnpaid: true, unpaidRestoreStatus: status } : { identityRestoreStatus: status })
        }
      });
    }
  }
}

/** Rend l’état d’origine exact, ou passe la main à l’autre motif de masquage encore actif. */
export async function restoreHidden(tx: Prisma.TransactionClient, scope: Prisma.EstablishmentWhereInput) {
  const base = { publicationStatus: "HIDDEN" as const, archivedAt: null };
  for (const status of PUBLIC_PUBLICATION_STATUSES) {
    const unpaid = { AND: [scope, base, { hiddenForUnpaid: true, unpaidRestoreStatus: status, identityRestoreStatus: null, owners: { none: UNPAID_OWNER } }] };
    const identity = { AND: [scope, base, { hiddenForUnpaid: false, identityRestoreStatus: status, owners: { some: VERIFIED } }] };
    for (const visible of [true, false]) {
      const was = visible ? { OR: [{ restoreVisible: true }, { restoreVisible: null }] } : { restoreVisible: false };
      const back = { publicationStatus: status, isVisible: visible, restoreVisible: null };
      await tx.establishment.updateMany({ where: { AND: [unpaid, was, { owners: { some: VERIFIED } }] }, data: { ...back, ...CLEARED_UNPAID } });
      await tx.establishment.updateMany({ where: { AND: [identity, was, { owners: { none: UNPAID_OWNER } }] }, data: { ...back, identityRestoreStatus: null } });
    }
    await tx.establishment.updateMany({ where: { AND: [unpaid, { owners: { none: VERIFIED } }] }, data: { identityRestoreStatus: status, ...CLEARED_UNPAID } });
    await tx.establishment.updateMany({
      where: { AND: [identity, { owners: { some: UNPAID_OWNER } }] },
      data: { identityRestoreStatus: null, hiddenForUnpaid: true, unpaidRestoreStatus: status }
    });
  }
}
