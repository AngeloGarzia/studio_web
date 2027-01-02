import { prisma } from "../infra/db.js";
import { AppError } from "./http.js";
import { resolveL2Commune } from "./communes.js";
import { isPublicPublicationStatus } from "./publicCatalog.js";
import { currentEstablishmentId } from "./establishmentContext.js";

export async function requirePublicLodging(establishmentId = currentEstablishmentId()) {
  const lodging = await prisma.establishment.findUnique({
    where: { id: establishmentId },
    select: {
      id: true,
      rentalKind: true,
      publicationStatus: true,
      isVisible: true,
      archivedAt: true,
      settings: { select: { city: true } }
    }
  });
  if (
    !lodging ||
    !lodging.isVisible ||
    lodging.archivedAt ||
    !isPublicPublicationStatus(lodging.publicationStatus) ||
    !resolveL2Commune(lodging.settings?.city)
  ) {
    throw new AppError("NOT_FOUND", 404);
  }
  return lodging;
}

export async function requirePublicSeasonalLodging(establishmentId = currentEstablishmentId()) {
  const lodging = await requirePublicLodging(establishmentId);
  if (lodging.rentalKind !== "FURNISHED_TOURISM") {
    throw new AppError("MONTHLY_NO_SEASONAL_BOOKING", 409);
  }
  return lodging;
}
