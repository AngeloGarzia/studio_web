import { CLEARED_UNPAID, initialSubscriptionStatus, restorable, restoreHidden, subscriptionYear } from "../../shared/subscription.js";
import { lockLodging } from "../../shared/lodgingLock.js";
import { Prisma, type PrismaClient } from "@prisma/client";
import { contains, type Page } from "../../shared/pagination.js";
import { AppError } from "../../shared/http.js";
import { allocateEstablishmentSlug } from "../../shared/establishmentSlug.js";
import { buildMediaFolder } from "../../shared/mediaFolder.js";
import { isPublicPublicationStatus, PUBLIC_MONTHLY_WHERE, PUBLIC_PUBLISHED_WHERE, PUBLIC_SEASONAL_WHERE } from "../../shared/publicCatalog.js";
import type { AppRole } from "../../shared/roles.js";

function splitPersonName(name: string | null | undefined): { firstName: string; lastName: string } {
  const trimmed = name?.trim() ?? "";
  const space = trimmed.indexOf(" ");
  if (!trimmed) return { firstName: "", lastName: "" };
  if (space < 0) return { firstName: "", lastName: trimmed };
  return { firstName: trimmed.slice(0, space), lastName: trimmed.slice(space + 1).trim() };
}

function emailLocalPart(email: string | null | undefined): string {
  const local = email?.split("@")[0]?.trim();
  return local || "Propriétaire";
}

/** Établissements dont l’utilisateur est membre ou propriétaire (fiche Owner liée). */
function linkedToUser(userId: string) {
  return {
    OR: [{ members: { some: { userId } } }, { owners: { some: { owner: { userId } } } }]
  };
}

/** Admin : tous. Gestionnaire : uniquement les biens confiés (membres). Propriétaire : ceux liés. */
function scopeForManager(userId: string, role: AppRole): Prisma.EstablishmentWhereInput {
  if (role === "ADMIN") return {};
  if (role === "MANAGER") return { members: { some: { userId } } };
  return linkedToUser(userId);
}

const PUBLIC_CARD_SELECT = {
  id: true,
  slug: true,
  name: true,
  rentalKind: true,
  description: true,
  descriptionEn: true,
  maxGuests: true,
  monthlyRentCents: true,
  monthlyChargesCents: true,
  pmrAccessible: true,
  petsAllowed: true,
  smokingAllowed: true,
  partiesAllowed: true,
  cancellationPolicy: true,
  cancellationPolicyEn: true,
  depositCents: true,
  depositReturnDays: true,
  tourismRegistrationNumber: true,
  settings: { select: { city: true, address: true, latitude: true, longitude: true, surfaceM2: true, equipments: true, minNights: true, checkInTime: true, checkOutTime: true } },
  coverMedia: { select: { id: true, type: true, isPublished: true } },
  portfolioMedia: {
    where: { isPublished: true, type: "image" },
    orderBy: [{ order: "asc" }, { createdAt: "asc" }],
    take: 8,
    select: { id: true }
  }
} satisfies Prisma.EstablishmentSelect;

export class PrismaEstablishmentRepository {
  constructor(private readonly prisma: PrismaClient) {}

  listForAdmin(userId: string, role: AppRole) {
    return this.prisma.establishment.findMany({
      where: scopeForManager(userId, role),
      orderBy: { createdAt: "asc" },
      include: {
        settings: { select: { studioName: true, address: true, city: true, latitude: true, longitude: true } },
        monthlyTenants: { orderBy: { name: "asc" } },
        owners: { orderBy: { createdAt: "asc" }, include: { owner: true } },
        coverMedia: { select: { id: true, type: true, isPublished: true } },
        portfolioMedia: {
          where: { isPublished: true, type: "image" },
          orderBy: [{ order: "asc" }, { createdAt: "asc" }],
          take: 8,
          select: { id: true }
        }
      }
    });
  }

  activeId(userId: string) {
    return this.prisma.user.findUnique({
      where: { id: userId },
      select: { activeEstablishmentId: true }
    });
  }

  findForAdmin(establishmentId: string, userId: string, role: AppRole) {
    return this.prisma.establishment.findFirst({
      where: { id: establishmentId, ...scopeForManager(userId, role) }
    });
  }

  firstLinkedId(userId: string, role: AppRole) {
    return this.prisma.establishment.findFirst({
      where: scopeForManager(userId, role),
      orderBy: { createdAt: "asc" },
      select: { id: true }
    });
  }

  createForAdmin(userId: string, name: string, rentalKind: "FURNISHED_TOURISM" | "UNFURNISHED_MONTHLY") {
    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: { email: true, phone: true, profileName: true, ownerProfile: { select: { id: true } } }
      });
      const slug = await allocateEstablishmentSlug(name, async (candidate) => {
        const existing = await tx.establishment.findUnique({ where: { slug: candidate }, select: { id: true } });
        return Boolean(existing);
      });
      const establishment = await tx.establishment.create({
        data: {
          name,
          slug,
          mediaFolder: buildMediaFolder(name),
          rentalKind,
          maxGuests: null,
          isDefault: false,
          isVisible: false,
          publicationStatus: "DRAFT",
          calendarUpdatedAt: new Date(),
          members: { create: { userId } },
          settings: { create: { studioName: name, equipments: [] } }
        }
      });
      const person = splitPersonName(user?.profileName);
      const ownerId =
        user?.ownerProfile?.id ??
        (
          await tx.owner.create({
            data: {
              userId,
              firstName: person.firstName,
              lastName: person.lastName || emailLocalPart(user?.email),
              email: user?.email ?? null,
              phone: user?.phone ?? null
            }
          })
        ).id;
      await tx.establishmentOwner.create({ data: { ownerId, establishmentId: establishment.id } });
      const year = subscriptionYear();
      await tx.ownerSubscription.upsert({
        where: { ownerId_year: { ownerId, year } },
        create: { ownerId, year, status: initialSubscriptionStatus(year) },
        update: {}
      });
      return establishment;
    });
  }

  updateForAdmin(
    establishmentId: string,
    data: {
      name?: string;
      rentalKind?: "FURNISHED_TOURISM" | "UNFURNISHED_MONTHLY";
      tenantName?: string | null;
      tenantEmail?: string | null;
      monthlyRentCents?: number;
      monthlyChargesCents?: number;
      description?: string;
      descriptionEn?: string;
      cancellationPolicyEn?: string;
      coverMediaId?: string | null;
      isVisible?: boolean;
      maxGuests?: number | null;
      publicationStatus?: "DRAFT" | "PENDING_REVIEW" | "PUBLISHED" | "PENDING_WITHDRAWAL" | "HIDDEN";
      tourismRegistrationNumber?: string | null;
      petsAllowed?: boolean | null;
      smokingAllowed?: boolean | null;
      partiesAllowed?: boolean | null;
      pmrAccessible?: boolean;
      cancellationPolicy?: string;
      depositCents?: number | null;
      depositReturnDays?: number | null;
    }
  ) {
    // Toute transition manuelle annule le rétablissement automatique après vérification.
    return this.prisma.establishment.update({
      where: { id: establishmentId },
      data: data.publicationStatus ? { ...data, identityRestoreStatus: null, restoreVisible: null, ...CLEARED_UNPAID } : data
    });
  }

  /** Valeurs brutes de commune : la normalisation L2 reste en JavaScript. */
  async listPublicCities(kind: "seasonal" | "monthly") {
    const rows = await this.prisma.siteSettings.findMany({
      where: { city: { not: null }, establishment: kind === "monthly" ? PUBLIC_MONTHLY_WHERE : PUBLIC_SEASONAL_WHERE },
      distinct: ["city"],
      select: { city: true }
    });
    return rows.map((row) => row.city ?? "");
  }

  listPublicCards(kind: "seasonal" | "monthly" = "seasonal", filters: Prisma.EstablishmentWhereInput = {}) {
    return this.prisma.establishment.findMany({
      where: { AND: [kind === "monthly" ? PUBLIC_MONTHLY_WHERE : PUBLIC_SEASONAL_WHERE, filters] },
      orderBy: { createdAt: "asc" },
      select: PUBLIC_CARD_SELECT

    });
  }

  findPublicBySlug(slug: string) {
    return this.prisma.establishment.findFirst({
      where: { slug, ...PUBLIC_PUBLISHED_WHERE },
      select: PUBLIC_CARD_SELECT

    });
  }

  listVisibleSlugs() {
    return this.prisma.establishment.findMany({
      where: PUBLIC_PUBLISHED_WHERE,
      orderBy: { createdAt: "asc" },
      select: { slug: true, updatedAt: true, settings: { select: { city: true } } }
    });
  }

  /** Même prédicat de chevauchement que Booking / CalendarBlock : start < endDemandé et end > débutDemandé. */
  async listUnavailableEstablishmentIds(start: Date, end: Date): Promise<string[]> {
    const [bookings, blocks] = await Promise.all([
      this.prisma.booking.findMany({
        where: {
          status: "CONFIRMED",
          startDate: { lt: end },
          endDate: { gt: start },
          establishment: PUBLIC_SEASONAL_WHERE
        },
        select: { establishmentId: true }
      }),
      this.prisma.calendarBlock.findMany({
        where: {
          startDate: { lt: end },
          endDate: { gt: start },
          establishment: PUBLIC_SEASONAL_WHERE
        },
        select: { establishmentId: true }
      })
    ]);
    return [...new Set([...bookings, ...blocks].map((row) => row.establishmentId))];
  }

  findPublishedImage(establishmentId: string, mediaId: string) {
    return this.prisma.portfolioMedia.findFirst({
      where: { id: mediaId, establishmentId, isPublished: true, type: "image" },
      select: { id: true }
    });
  }

  listPublishedImages(establishmentId: string) {
    return this.prisma.portfolioMedia.findMany({
      where: { establishmentId, isPublished: true, type: "image" },
      orderBy: [{ order: "asc" }, { createdAt: "asc" }],
      select: { id: true, title: true }
    });
  }

  countEstablishments() {
    return this.prisma.establishment.count();
  }

  findReplacement(establishmentId: string) {
    return this.prisma.establishment.findFirst({
      where: { id: { not: establishmentId }, archivedAt: null },
      orderBy: { createdAt: "asc" },
      select: { id: true }
    });
  }

  savePublicIdentity(establishmentId: string, data: { studioName?: string; address?: string | null; city?: string | null }) {
    return this.prisma.siteSettings.upsert({
      where: { establishmentId },
      update: data,
      create: {
        establishmentId,
        studioName: data.studioName ?? "Établissement",
        address: data.address ?? null,
        city: data.city ?? null,
        equipments: []
      }
    });
  }

  /** Traces qui interdisent une suppression définitive. */
  async countTraces(establishmentId: string, db: Prisma.TransactionClient = this.prisma) {
    const where = { establishmentId };
    const counts = await Promise.all([
      db.booking.count({ where }),
      db.review.count({ where }),
      db.quittance.count({ where }),
      db.rentReceipt.count({ where }),
      db.monthlyTenant.count({ where }),
      db.chargeRegularization.count({ where }),
      db.listingReport.count({ where }),
      db.message.count({ where: { conversation: where } })
    ]);
    return counts.reduce((a, c) => a + c, 0);
  }

  deleteEstablishment(establishmentId: string, replacementId: string) {
    return this.prisma.$transaction(async (tx) => {
      await lockLodging(tx, establishmentId);
      // Autorité finale sous verrou de ligne : une attente de rétablissement née
      // après les contrôles du service bloque encore la suppression définitive.
      await tx.$queryRaw`SELECT id FROM "Establishment" WHERE id = ${establishmentId} FOR UPDATE`;
      const current = await tx.establishment.findUnique({ where: { id: establishmentId } });
      if (!current) throw new AppError("NOT_FOUND", 404);
      if (restorable(current)) {
        throw new AppError("RESTORE_PENDING", 409, "Ce logement est en attente de rétablissement automatique. Il ne peut pas être supprimé définitivement avant la résolution de cette attente.");
      }
      if (isPublicPublicationStatus(current.publicationStatus)) {
        throw new AppError("WITHDRAWAL_REQUIRED", 409, "Validez d’abord le retrait de ce logement avant de le supprimer.");
      }
      if ((await this.countTraces(establishmentId, tx)) > 0) throw new AppError("ARCHIVE_REQUIRED", 409);
      if (!(await tx.establishment.findFirst({ where: { id: replacementId, archivedAt: null }, select: { id: true } }))) throw new AppError("LAST_ESTABLISHMENT", 409);
      if (current.isDefault) {
        await tx.establishment.update({ where: { id: replacementId }, data: { isDefault: true } });
      }
      await tx.user.updateMany({
        where: { activeEstablishmentId: establishmentId },
        data: { activeEstablishmentId: replacementId }
      });
      await tx.message.deleteMany({ where: { conversation: { establishmentId } } });
      await tx.quittance.deleteMany({ where: { establishmentId } });
      await tx.establishment.update({ where: { id: establishmentId }, data: { coverMediaId: null } });
      await tx.establishment.delete({ where: { id: establishmentId } });
    });
  }

  countTenants(establishmentId: string) {
    return this.prisma.monthlyTenant.count({ where: { establishmentId } });
  }

  createTenant(
    establishmentId: string,
    data: { name: string; firstName: string; lastName: string; email: string | null; phone: string | null; leaseStart: Date }
  ) {
    return this.prisma.monthlyTenant.create({ data: { establishmentId, ...data } });
  }

  listOwnerContacts(establishmentId: string) {
    return this.prisma.establishmentOwner.findMany({
      where: { establishmentId },
      orderBy: { createdAt: "asc" },
      select: {
        owner: { select: { id: true, userId: true, email: true, firstName: true, lastName: true, isCompany: true, signaturePng: true } }
      }
    });
  }

  findTenant(establishmentId: string, tenantId: string) {
    return this.prisma.monthlyTenant.findFirst({
      where: { id: tenantId, establishmentId },
      include: { receipts: { orderBy: { periodFrom: "desc" } } }
    });
  }

  updateTenant(
    establishmentId: string,
    tenantId: string,
    data: {
      name: string;
      firstName: string;
      lastName: string;
      formerAddress: string | null;
      phone: string | null;
      email: string | null;
      visaNumber: string | null;
      nationality: string | null;
      birthDate: Date | null;
      leaseStart: Date;
    }
  ) {
    return this.prisma.monthlyTenant.updateMany({ where: { id: tenantId, establishmentId }, data });
  }

  upsertReceipt(data: {
    tenantId: string;
    establishmentId: string;
    periodFrom: Date;
    periodTo: Date;
    rentCents: number;
    chargesCents: number;
    receivedCents: number;
    paymentDate: Date;
    paymentMethod: string;
    place: string;
    issueDate: Date;
    bailleurName: string;
    bailleurAddress: string;
    bailleurPhone: string;
    bailleurEmail: string;
    logement: string;
    sentTo: string;
  }) {
    const lastSentAt = new Date();
    return this.prisma.rentReceipt.upsert({
      where: { tenantId_periodFrom: { tenantId: data.tenantId, periodFrom: data.periodFrom } },
      create: { ...data, lastSentAt },
      update: { ...data, lastSentAt }
    });
  }

  findReceipt(establishmentId: string, tenantId: string, receiptId: string) {
    return this.prisma.rentReceipt.findFirst({ where: { id: receiptId, establishmentId, tenantId } });
  }

  createQuittance(data: {
    establishmentId: string;
    tenantIds: string[];
    ownerIds: string[];
    periodFrom: Date;
    periodTo: Date;
    rentCents: number;
    chargesCents: number;
    receivedCents: number;
    paymentDate: Date;
    paymentMethod: string;
    place: string;
    issueDate: Date;
    bailleurName: string;
    bailleurAddress: string;
    bailleurPhone: string;
    bailleurEmail: string;
    tenantName: string;
    logement: string;
    sentTo: string;
    feeLines: Prisma.InputJsonValue;
    status?: "PENDING" | "SENT" | "FAILED";
  }) {
    const tenantIds = [...new Set(data.tenantIds)];
    const ownerIds = [...new Set(data.ownerIds)];
    if (tenantIds.length < 1 || ownerIds.length < 1) throw new AppError("QUITTANCE_PARTIES_REQUIRED", 409);
    return this.prisma.quittance.create({
      data: {
        establishmentId: data.establishmentId,
        status: data.status ?? "PENDING",
        periodFrom: data.periodFrom,
        periodTo: data.periodTo,
        rentCents: data.rentCents,
        chargesCents: data.chargesCents,
        receivedCents: data.receivedCents,
        paymentDate: data.paymentDate,
        paymentMethod: data.paymentMethod,
        place: data.place,
        issueDate: data.issueDate,
        bailleurName: data.bailleurName,
        bailleurAddress: data.bailleurAddress,
        bailleurPhone: data.bailleurPhone,
        bailleurEmail: data.bailleurEmail,
        tenantName: data.tenantName,
        logement: data.logement,
        sentTo: data.sentTo,
        feeLines: data.feeLines,
        tenants: { create: tenantIds.map((tenantId) => ({ tenantId })) },
        owners: { create: ownerIds.map((ownerId) => ({ ownerId })) }
      }
    });
  }

  markQuittance(id: string, status: "SENT" | "FAILED") {
    return this.prisma.quittance.update({
      where: { id },
      data: status === "SENT" ? { status, sentAt: new Date() } : { status }
    });
  }

  countQuittancesForTenant(tenantId: string) {
    return this.prisma.quittanceTenant.count({ where: { tenantId } });
  }

  countQuittancesForOwner(ownerId: string) {
    return this.prisma.quittanceOwner.count({ where: { ownerId } });
  }

  ownerIdsWithSignature(ids?: string[]) {
    if (ids) return this.prisma.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "Owner" WHERE "signaturePng" IS NOT NULL AND "id" = ANY(${ids}::text[])`;
    return this.prisma.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "Owner" WHERE "signaturePng" IS NOT NULL`;
  }

  findSignature(ownerId: string) {
    return this.prisma.owner.findUnique({ where: { id: ownerId }, select: { signaturePng: true } });
  }

  saveSignature(ownerId: string, signaturePng: Buffer | null) {
    return this.prisma.owner.update({
      where: { id: ownerId },
      data: { signaturePng: signaturePng ? Uint8Array.from(signaturePng) : null }
    });
  }

  deleteTenant(establishmentId: string, tenantId: string) {
    return this.prisma.monthlyTenant.deleteMany({ where: { id: tenantId, establishmentId } });
  }

  listOwners(establishmentIds?: string[]) {
    return this.prisma.owner.findMany({
      where: establishmentIds
        ? { establishments: { some: { establishmentId: { in: establishmentIds } } } }
        : undefined,
      orderBy: [{ lastName: "asc" }, { firstName: "asc" }, { id: "asc" }],
      include: {
        establishments: {
          where: establishmentIds ? { establishmentId: { in: establishmentIds } } : undefined,
          include: { establishment: { select: { id: true, name: true } } },
          orderBy: { createdAt: "asc" }
        }
      }
    });
  }

  createOwner(data: { firstName: string; lastName: string; email: string | null; phone: string | null }) {
    return this.prisma.owner.create({ data });
  }

  updateOwner(ownerId: string, data: { firstName: string; lastName: string; email: string | null; phone: string | null }) {
    return this.prisma.owner.update({ where: { id: ownerId }, data });
  }

  findOwner(ownerId: string) {
    return this.prisma.owner.findUnique({
      where: { id: ownerId },
      include: { establishments: { select: { establishmentId: true } } }
    });
  }

  countOwners(establishmentId: string) {
    return this.prisma.establishmentOwner.count({ where: { establishmentId } });
  }

  findOwnerLink(establishmentId: string, ownerId: string) {
    return this.prisma.establishmentOwner.findUnique({
      where: { ownerId_establishmentId: { ownerId, establishmentId } }
    });
  }

  attachOwner(establishmentId: string, ownerId: string, outerTx?: Prisma.TransactionClient) {
    const run = async (tx: Prisma.TransactionClient) => {
      await tx.establishmentOwner.create({ data: { establishmentId, ownerId } });
      const owner = await tx.owner.findUnique({ where: { id: ownerId }, select: { userId: true } });
      if (owner?.userId) {
        await tx.establishmentMember.upsert({
          where: { userId_establishmentId: { userId: owner.userId, establishmentId } },
          create: { userId: owner.userId, establishmentId },
          update: {}
        });
      }
    };
    return outerTx ? run(outerTx) : this.prisma.$transaction(run);
  }

  /** Quand un compte est rattaché à une fiche propriétaire, il devient membre de ses établissements. */
  ensureOwnerMemberships(ownerId: string, userId: string) {
    return this.prisma.$transaction(async (tx) => {
      const links = await tx.establishmentOwner.findMany({ where: { ownerId }, select: { establishmentId: true } });
      for (const link of links) {
        await tx.establishmentMember.upsert({
          where: { userId_establishmentId: { userId, establishmentId: link.establishmentId } },
          create: { userId, establishmentId: link.establishmentId },
          update: {}
        });
      }
    });
  }

  detachOwner(establishmentId: string, ownerId: string) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Establishment" WHERE id = ${establishmentId} FOR UPDATE`;
      const links = await tx.establishmentOwner.findMany({
        where: { establishmentId },
        select: { ownerId: true, owner: { select: { identityVerifiedAt: true } }, establishment: { select: { publicationStatus: true } } }
      });
      const target = links.find((l) => l.ownerId === ownerId);
      if (target) {
        if (links.length <= 1) throw new AppError("LAST_OWNER", 409);
        const live = ["PUBLISHED", "PENDING_WITHDRAWAL"].includes(target.establishment.publicationStatus);
        if (live && target.owner.identityVerifiedAt && !links.some((l) => l.ownerId !== ownerId && l.owner.identityVerifiedAt)) {
          throw new AppError("LAST_VERIFIED_OWNER", 409);
        }
      }
      const owner = await tx.owner.findUnique({ where: { id: ownerId }, select: { userId: true } });
      await tx.establishmentOwner.deleteMany({ where: { establishmentId, ownerId } });
      // Le départ du propriétaire fautif peut suffire : rétablir, ou passer la main à l’autre cause.
      await restoreHidden(tx, { id: establishmentId });
      if (!owner?.userId) return;
      const stillLinked = await tx.establishmentOwner.findFirst({
        where: { establishmentId, owner: { userId: owner.userId } },
        select: { ownerId: true }
      });
      if (stillLinked) return;
      await tx.establishmentMember.deleteMany({ where: { userId: owner.userId, establishmentId } });
      await tx.user.updateMany({
        where: { id: owner.userId, activeEstablishmentId: establishmentId },
        data: { activeEstablishmentId: null }
      });
    });
  }

  /** Retire l’appartenance d’un compte délié d’une fiche, sans toucher aux autres établissements encore liés. */
  revokeOwnerUserAccess(ownerId: string, userId: string) {
    return this.prisma.$transaction(async (tx) => {
      const links = await tx.establishmentOwner.findMany({ where: { ownerId }, select: { establishmentId: true } });
      for (const link of links) {
        const stillLinked = await tx.establishmentOwner.findFirst({
          where: { establishmentId: link.establishmentId, owner: { userId } },
          select: { ownerId: true }
        });
        if (stillLinked) continue;
        await tx.establishmentMember.deleteMany({
          where: { userId, establishmentId: link.establishmentId }
        });
        await tx.user.updateMany({
          where: { id: userId, activeEstablishmentId: link.establishmentId },
          data: { activeEstablishmentId: null }
        });
      }
    });
  }

  deleteOwner(ownerId: string) {
    return this.prisma.owner.delete({ where: { id: ownerId } });
  }

  /** D2/M1 : le masquage gestionnaire se fait en base, avant la découpe en pages. */
  private async managerVisibleUserIds(ids: string[], { skip, take }: Page) {
    const norm = (col: string) => Prisma.raw(`lower(regexp_replace(coalesce(${col}, ''), '^\\s+|\\s+$', '', 'g'))`);
    const trim = (col: string) => Prisma.raw(`regexp_replace(coalesce(${col}, ''), '^\\s+|\\s+$', '', 'g')`);
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
      WITH scoped_owners AS (
        SELECT o."email", o."phone" FROM "Owner" o
        WHERE EXISTS (SELECT 1 FROM "EstablishmentOwner" l WHERE l."ownerId" = o."id" AND l."establishmentId" = ANY(${ids}::text[]))
      )
      SELECT u."id" FROM "User" u
      WHERE (
        EXISTS (SELECT 1 FROM "Booking" b WHERE b."userId" = u."id" AND b."establishmentId" = ANY(${ids}::text[]))
        OR EXISTS (SELECT 1 FROM "Conversation" c WHERE c."clientId" = u."id" AND c."establishmentId" = ANY(${ids}::text[]))
        OR EXISTS (SELECT 1 FROM "EstablishmentMember" m WHERE m."userId" = u."id" AND m."establishmentId" = ANY(${ids}::text[]))
      )
      AND u."role"::text <> 'OWNER'
      AND NOT EXISTS (SELECT 1 FROM "Owner" o WHERE o."userId" = u."id")
      AND NOT EXISTS (SELECT 1 FROM "MonthlyTenant" t WHERE t."userId" = u."id")
      AND NOT EXISTS (SELECT 1 FROM "MonthlyTenant" t WHERE t."establishmentId" = ANY(${ids}::text[]) AND ${norm('t."email"')} = ${norm('u."email"')})
      AND NOT EXISTS (SELECT 1 FROM scoped_owners o WHERE ${norm('o."email"')} = ${norm('u."email"')}
        OR (${trim('o."phone"')} <> '' AND ${trim('o."phone"')} = ${trim('u."phone"')}))
      ORDER BY u."email" ASC
      LIMIT ${take} OFFSET ${skip}`;
    return rows.map((row) => row.id);
  }

  async listDirectory(establishmentIds: string[] | undefined, page: Page, masked = false, terms: string[] = []) {
    const account = { select: { id: true, email: true, profileName: true, phone: true, role: true } };
    const scoped = Boolean(establishmentIds);
    const ids = establishmentIds ?? [];
    const maskedIds = masked ? await this.managerVisibleUserIds(ids, page) : null;
    const inScope = scoped ? { establishmentId: { in: ids } } : {};
    const person = (c: ReturnType<typeof contains>) => [{ firstName: c }, { lastName: c }];
    const contact = (c: ReturnType<typeof contains>) => [{ email: c }, { phone: c }, { user: { is: { OR: [{ email: c }, { profileName: c }] } } }];
    const ownerTerms: Prisma.OwnerWhereInput[] = terms.map(contains).map((c) => ({
      OR: [
        ...person(c),
        { companyName: c },
        { establishments: { some: { ...inScope, establishment: { name: c } } } },
        ...(masked ? [] : [...contact(c), { address: c }])
      ]
    }));
    const tenantTerms: Prisma.MonthlyTenantWhereInput[] = terms.map(contains).map((c) => ({
      OR: [...person(c), ...contact(c), { name: c }, { formerAddress: c }, { visaNumber: c }, { nationality: c }, { establishment: { name: c } }]
    }));
    return Promise.all([
      this.prisma.owner.findMany({
        where: { ...(scoped ? { establishments: { some: inScope } } : {}), AND: ownerTerms },
        orderBy: [{ lastName: "asc" }, { firstName: "asc" }, { id: "asc" }],
        ...page,
        include: {
          user: account,
          establishments: {
            where: scoped ? { establishmentId: { in: ids } } : undefined,
            include: { establishment: { select: { id: true, name: true } } },
            orderBy: { createdAt: "asc" }
          }
        }
      }),
      this.prisma.monthlyTenant.findMany({
        where: masked ? { id: { in: [] } } : { ...inScope, AND: tenantTerms },
        orderBy: [{ lastName: "asc" }, { firstName: "asc" }, { id: "asc" }],
        ...page,
        include: {
          user: account,
          establishment: { select: { id: true, name: true, rentalKind: true } }
        }
      }),
      this.prisma.user.findMany({
        ...(maskedIds ? {} : page),
        where: maskedIds
          ? { id: { in: maskedIds } }
          : scoped
          ? {
              OR: [
                { ownerProfile: { establishments: { some: { establishmentId: { in: ids } } } } },
                { tenantProfile: { establishmentId: { in: ids } } },
                { bookings: { some: { establishmentId: { in: ids } } } },
                { conversation: { some: { establishmentId: { in: ids } } } },
                { memberships: { some: { establishmentId: { in: ids } } } }
              ]
            }
          : undefined,
        orderBy: { email: "asc" },
        select: {
          id: true,
          email: true,
          profileName: true,
          phone: true,
          role: true,
          isGuest: true,
          tenantProfile: { select: { id: true } },
          ownerProfile: { select: { id: true } }
        }
      }),
      this.prisma.establishment.findMany({
        where: {
          rentalKind: "UNFURNISHED_MONTHLY",
          ...(scoped ? { id: { in: ids } } : {})
        },
        orderBy: [{ name: "asc" }, { id: "asc" }],
        ...page,
        select: { id: true, name: true }
      })
    ]);
  }

  findOwnerUserLink(userId: string) {
    return this.prisma.owner.findUnique({ where: { userId }, select: { id: true } });
  }

  findTenantUserLink(userId: string) {
    return this.prisma.monthlyTenant.findUnique({ where: { userId }, select: { id: true } });
  }

  findEstablishment(establishmentId: string) {
    return this.prisma.establishment.findUnique({
      where: { id: establishmentId },
      select: { id: true, rentalKind: true, publicationStatus: true, description: true, monthlyRentCents: true }
    });
  }

  countPublishedPhotos(establishmentId: string) {
    return this.prisma.portfolioMedia.count({
      where: { establishmentId, isPublished: true, type: "image" }
    });
  }

  hasPricedNight(establishmentId: string) {
    return this.prisma.dayConfig.findFirst({
      where: { establishmentId, priceCents: { gt: 0 } },
      select: { id: true }
    });
  }

  ownersIdentityReady(establishmentId: string) {
    return this.prisma.establishmentOwner.findFirst({
      where: { establishmentId, owner: { identityVerifiedAt: { not: null } } },
      select: { ownerId: true }
    });
  }

  markOwnerIdentity(ownerId: string) {
    return this.prisma.owner.update({
      where: { id: ownerId },
      data: { identityVerifiedAt: new Date() }
    });
  }

  touchCalendar(establishmentId: string) {
    return this.prisma.establishment.update({
      where: { id: establishmentId },
      data: { calendarUpdatedAt: new Date(), calendarReminderCount: 0, calendarReminderAt: null }
    });
  }

  findTenantById(tenantId: string) {
    return this.prisma.monthlyTenant.findUnique({ where: { id: tenantId }, select: { id: true, establishmentId: true } });
  }

  updateDirectoryTenant(
    tenantId: string,
    data: {
      name: string;
      firstName: string;
      lastName: string;
      formerAddress: string | null;
      phone: string | null;
      email: string | null;
      visaNumber: string | null;
      nationality: string | null;
      birthDate: Date | null;
      leaseStart: Date;
      establishmentId: string;
      userId: string | null;
    }
  ) {
    return this.prisma.monthlyTenant.update({ where: { id: tenantId }, data });
  }

  updateDirectoryOwner(
    ownerId: string,
    data: {
      firstName: string;
      lastName: string;
      email: string | null;
      phone: string | null;
      address: string | null;
      isCompany: boolean;
      companyName: string | null;
      userId: string | null;
    }
  ) {
    return this.prisma.owner.update({ where: { id: ownerId }, data });
  }

  countAdmins() {
    return this.prisma.user.count({ where: { role: "ADMIN", isGuest: false } });
  }

  findUserRole(userId: string) {
    return this.prisma.user.findUnique({ where: { id: userId }, select: { id: true, role: true } });
  }

  findOwnerAccount(ownerId: string) {
    return this.prisma.owner.findUnique({
      where: { id: ownerId },
      select: { id: true, firstName: true, lastName: true, user: { select: { id: true, email: true } } }
    });
  }

  findTenantAccount(tenantId: string) {
    return this.prisma.monthlyTenant.findUnique({
      where: { id: tenantId },
      select: { id: true, firstName: true, lastName: true, name: true, user: { select: { id: true, email: true } } }
    });
  }

  createDirectoryOwner(data: {
    firstName: string;
    lastName: string;
    email: string | null;
    phone: string | null;
    address: string | null;
    isCompany: boolean;
    companyName: string | null;
    user: {
      email: string;
      passwordHash: string;
      profileName: string | null;
      phone: string | null;
      role: AppRole;
      mustSetPassword: boolean;
    } | null;
  }) {
    return this.prisma.$transaction(async (tx) => {
      const userId = data.user ? (await tx.user.create({ data: { ...data.user, isGuest: false } })).id : null;
      return tx.owner.create({
        data: {
          firstName: data.firstName,
          lastName: data.lastName,
          email: data.email,
          phone: data.phone,
          address: data.address,
          isCompany: data.isCompany,
          companyName: data.companyName,
          userId
        }
      });
    });
  }

  createDirectoryTenant(data: {
    name: string;
    firstName: string;
    lastName: string;
    email: string | null;
    phone: string | null;
    establishmentId: string;
    leaseStart: Date;
    user: {
      email: string;
      passwordHash: string;
      profileName: string | null;
      phone: string | null;
      role: AppRole;
      mustSetPassword: boolean;
    } | null;
  }) {
    return this.prisma.$transaction(async (tx) => {
      const userId = data.user ? (await tx.user.create({ data: { ...data.user, isGuest: false } })).id : null;
      return tx.monthlyTenant.create({
        data: {
          name: data.name,
          firstName: data.firstName,
          lastName: data.lastName,
          email: data.email,
          phone: data.phone,
          establishmentId: data.establishmentId,
          leaseStart: data.leaseStart,
          userId
        }
      });
    });
  }

  createAccountForOwner(
    ownerId: string,
    user: {
      email: string;
      passwordHash: string;
      profileName: string | null;
      phone: string | null;
      role: AppRole;
      mustSetPassword: boolean;
    }
  ) {
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.user.create({ data: { ...user, isGuest: false } });
      await tx.owner.update({ where: { id: ownerId }, data: { userId: created.id } });
      return created;
    });
  }

  createAccountForTenant(
    tenantId: string,
    user: {
      email: string;
      passwordHash: string;
      profileName: string | null;
      phone: string | null;
      role: AppRole;
      mustSetPassword: boolean;
    }
  ) {
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.user.create({ data: { ...user, isGuest: false } });
      await tx.monthlyTenant.update({ where: { id: tenantId }, data: { userId: created.id } });
      return created;
    });
  }

  updateUserPassword(userId: string, passwordHash: string) {
    return this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash, sessionVersion: { increment: 1 } }
    });
  }

  setPasswordSetup(userId: string, tokenHash: string, expires: Date) {
    return this.prisma.user.update({
      where: { id: userId },
      data: { passwordSetupTokenHash: tokenHash, passwordSetupExpires: expires }
    });
  }

  updateUserAccount(
    userId: string,
    data: {
      email: string;
      profileName: string | null;
      phone: string | null;
      role: AppRole;
      passwordHash?: string;
      invalidateSessions?: boolean;
    }
  ) {
    const { invalidateSessions, ...fields } = data;
    return this.prisma.user.update({
      where: { id: userId },
      data: {
        ...fields,
        ...(invalidateSessions ? { sessionVersion: { increment: 1 } } : {})
      }
    });
  }

  activate(userId: string, establishmentId: string) {
    return this.prisma.user.update({
      where: { id: userId },
      data: { activeEstablishmentId: establishmentId },
      select: { activeEstablishmentId: true }
    });
  }

  listManagers(page: Page) {
    return this.prisma.user.findMany({
      ...page,
      where: { role: "MANAGER" },
      orderBy: { email: "asc" },
      select: {
        id: true,
        email: true,
        profileName: true,
        phone: true,
        memberships: {
          include: { establishment: { select: { id: true, name: true } } },
          orderBy: { establishmentId: "asc" }
        }
      }
    });
  }

  createManagerUser(data: {
    email: string;
    passwordHash: string;
    profileName: string | null;
    phone: string | null;
  }) {
    return this.prisma.user.create({
      data: { ...data, role: "MANAGER", isGuest: false, mustSetPassword: true }
    });
  }

  async replaceManagerMemberships(userId: string, establishmentIds: string[]) {
    await this.prisma.$transaction(async (tx) => {
      await tx.establishmentMember.deleteMany({ where: { userId } });
      if (establishmentIds.length === 0) return;
      await tx.establishmentMember.createMany({
        data: establishmentIds.map((establishmentId) => ({ userId, establishmentId })),
        skipDuplicates: true
      });
    });
  }

  findEstablishmentsByIds(ids: string[]) {
    return this.prisma.establishment.findMany({
      where: { id: { in: ids } },
      select: { id: true }
    });
  }
}
