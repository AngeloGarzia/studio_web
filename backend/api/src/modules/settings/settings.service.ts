import { assertNotEmptied, guardsEmptyFields } from "../../shared/listingFields.js";
import { geocodeAddress } from "../../infra/geocode.js";
import { DEFAULT_PUBLIC_SETTINGS, type UpdateSettingsBody } from "./settings.dto.js";
import type { SettingsRepository } from "./settings.repository.js";

export class SettingsService {
  constructor(private readonly settings: SettingsRepository) {}

  async getPublic() {
    const row = await this.settings.findFirst();
    if (!row) return DEFAULT_PUBLIC_SETTINGS;
    // Pas de flags d’exploitation internes (auto-confirm) sur l’API publique.
    return {
      studioName: row.studioName,
      heroPoints: row.heroPoints,
      heroPointsEn: row.heroPointsEn,
      ownerName: row.ownerName,
      // Adresse exacte jamais publique : commune seulement, adresse complète après confirmation.
      address: null,
      city: row.city,
      phone: row.phone,
      publicEmail: row.publicEmail,
      lodgingType: row.lodgingType,
      surfaceM2: row.surfaceM2,
      equipments: row.equipments,
      socialLinks: row.socialLinks,
      minNights: row.minNights,
      checkInTime: row.checkInTime,
      checkOutTime: row.checkOutTime,
      maintenanceMode: row.maintenanceMode
    };
  }

  async getAdmin() {
    return this.settings.findFirst();
  }

  async upsert(body: UpdateSettingsBody) {
    const data: Record<string, unknown> = {};
    const set = (k: string, v: unknown) => {
      if (v !== undefined) data[k] = v;
    };
    set("studioName", body.studioName);
    set("heroPoints", body.heroPoints);
    set("heroPointsEn", body.heroPointsEn);
    set("ownerName", body.ownerName);
    set("address", body.address);
    if (body.city !== undefined) {
      const { resolveL2Commune, CITY_OUT_OF_SCOPE_MESSAGE } = await import("../../shared/communes.js");
      const { AppError } = await import("../../shared/http.js");
      const trimmed = body.city?.trim() ?? "";
      if (trimmed) {
        const resolved = resolveL2Commune(trimmed);
        if (!resolved) throw new AppError("CITY_OUT_OF_SCOPE", 400, CITY_OUT_OF_SCOPE_MESSAGE);
        body = { ...body, city: resolved };
      } else {
        const { prisma } = await import("../../infra/db.js");
        const { currentEstablishmentId } = await import("../../shared/establishmentContext.js");
        const { effectivePublic } = await import("../../shared/subscription.js");
        const lodging = await prisma.establishment.findUnique({
          where: { id: currentEstablishmentId() }
        });
        if (lodging && effectivePublic(lodging)) {
          throw new AppError("CITY_OUT_OF_SCOPE", 400, CITY_OUT_OF_SCOPE_MESSAGE);
        }
        body = { ...body, city: null };
      }
    }
    set("city", body.city);
    set("phone", body.phone);
    set("publicEmail", body.publicEmail);
    set("lodgingType", body.lodgingType);
    set("surfaceM2", body.surfaceM2);
    set("equipments", body.equipments);
    set("socialLinks", body.socialLinks);
    set("minNights", body.minNights);
    set("checkInTime", body.checkInTime);
    set("checkOutTime", body.checkOutTime);
    set("bookingAutoConfirm", false);
    set("maintenanceMode", body.maintenanceMode);

    const existing = await this.settings.findFirst();
    if (existing && (body.checkInTime !== undefined || body.checkOutTime !== undefined)) {
      const { prisma } = await import("../../infra/db.js");
      const { currentEstablishmentId } = await import("../../shared/establishmentContext.js");
      const lodging = await prisma.establishment.findUnique({ where: { id: currentEstablishmentId() } });
      if (lodging && guardsEmptyFields(lodging)) {
        assertNotEmptied({ ...lodging, checkInTime: existing.checkInTime, checkOutTime: existing.checkOutTime }, { checkInTime: body.checkInTime, checkOutTime: body.checkOutTime }, body.acceptEmpty);
      }
    }
    const nextAddress = body.address !== undefined ? body.address : (existing?.address ?? null);
    const nextCity = body.city !== undefined ? body.city : (existing?.city ?? null);
    const addressChanged = body.address !== undefined && body.address !== (existing?.address ?? null);
    const cityChanged = body.city !== undefined && body.city !== (existing?.city ?? null);

    if (addressChanged || cityChanged || !existing) {
      const query = [nextAddress?.trim(), nextCity?.trim()].filter(Boolean).join(", ");
      if (!query) {
        data.latitude = null;
        data.longitude = null;
      } else {
        const point = await geocodeAddress({ address: nextAddress, city: nextCity });
        data.latitude = point?.latitude ?? null;
        data.longitude = point?.longitude ?? null;
      }
    }

    if (body.city !== undefined && !body.city) {
      // Commune vidée : re-vérifier sous verrou de ligne, un rétablissement a pu
      // survenir pendant le géocodage.
      const { prisma } = await import("../../infra/db.js");
      const { currentEstablishmentId } = await import("../../shared/establishmentContext.js");
      const { CITY_OUT_OF_SCOPE_MESSAGE } = await import("../../shared/communes.js");
      const { AppError } = await import("../../shared/http.js");
      const { effectivePublic } = await import("../../shared/subscription.js");
      const establishmentId = currentEstablishmentId();
      return prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Establishment" WHERE id = ${establishmentId} FOR UPDATE`;
        const lodging = await tx.establishment.findUnique({ where: { id: establishmentId } });
        if (lodging && effectivePublic(lodging)) {
          throw new AppError("CITY_OUT_OF_SCOPE", 400, CITY_OUT_OF_SCOPE_MESSAGE);
        }
        if (existing) return tx.siteSettings.update({ where: { id: existing.id }, data: data as never });
        return tx.siteSettings.create({
          data: { studioName: body.studioName ?? "Studio des Grenadiers", ...data, establishmentId } as never
        });
      });
    }
    if (existing) return this.settings.update(existing.id, data);
    return this.settings.create({
      studioName: body.studioName ?? "Studio des Grenadiers",
      ...data
    });
  }
}
