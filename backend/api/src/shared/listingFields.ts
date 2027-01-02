import { z } from "zod";
import { AppError } from "./http.js";
import { isPublicPublicationStatus } from "./publicCatalog.js";

export const AcceptEmptySchema = z.array(z.enum(["cancellation", "times", "houseRules", "capacity"])).max(4);

const LABELS: Record<string, string> = {
  cancellation: "conditions d’annulation",
  times: "horaires d’arrivée et de départ",
  houseRules: "règles du logement (animaux, fumeur, fêtes)",
  capacity: "capacité d’accueil"
};

type Fields = {
  cancellationPolicy: string;
  maxGuests: number | null;
  petsAllowed: boolean | null;
  smokingAllowed: boolean | null;
  partiesAllowed: boolean | null;
  checkInTime?: string | null;
  checkOutTime?: string | null;
};

export function emptyListingFields(f: Fields): string[] {
  return [
    !f.cancellationPolicy.trim() && "cancellation",
    (!f.checkInTime?.trim() || !f.checkOutTime?.trim()) && "times",
    [f.petsAllowed, f.smokingAllowed, f.partiesAllowed].includes(null) && "houseRules",
    f.maxGuests == null && "capacity"
  ].filter((x): x is string => Boolean(x));
}

export function assertEmptyAccepted(empty: string[], accepted: readonly string[] = []) {
  const missing = empty.filter((f) => !accepted.includes(f));
  if (missing.length) {
    throw new AppError("LISTING_FIELDS_EMPTY", 409, `Champs non renseignés : ${missing.map((f) => LABELS[f]).join(", ")}.`, { fields: missing });
  }
}

type State = {
  rentalKind: string;
  publicationStatus: string;
  hiddenForUnpaid: boolean;
  identityRestoreStatus: string | null;
  archivedStatus: string | null;
};

/** Publié, ou appelé à le redevenir sans repasser par la publication. */
export function guardsEmptyFields(e: State) {
  return (
    e.rentalKind === "FURNISHED_TOURISM" &&
    (isPublicPublicationStatus(e.publicationStatus) || e.hiddenForUnpaid || e.identityRestoreStatus != null || isPublicPublicationStatus(e.archivedStatus))
  );
}

/** Après publication, vider un champ demande la même confirmation qu’à la publication. */
export function assertNotEmptied(before: Fields, patch: Partial<Fields>, accepted?: readonly string[]) {
  const defined = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
  const was = emptyListingFields(before);
  assertEmptyAccepted(emptyListingFields({ ...before, ...defined }).filter((f) => !was.includes(f)), accepted);
}
