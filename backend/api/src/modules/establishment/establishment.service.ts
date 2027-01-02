import { assertEmptyAccepted, assertNotEmptied, emptyListingFields, guardsEmptyFields } from "../../shared/listingFields.js";
import { lockLodging } from "../../shared/lodgingLock.js";
import { CLEARED_UNPAID, effectivePublic, hideRestorable, restorable, restoreHidden, subscriptionYearsToPrepare, UNPAID_OWNER, initialSubscriptionStatus, subscriptionYear } from "../../shared/subscription.js";
import { assertEmailFree, issueSetupLink } from "../../shared/accountLinks.js";
import { randomUUID } from "node:crypto";
import { cleanupObject } from "../../shared/storageCleanup.js";
import type { ObjectStorage } from "../../infra/s3.js";
import { checkStays, fromPrices, type FromPrice, type StayCheck } from "../../shared/catalogPricing.js";
import { isPublicPublicationStatus } from "../../shared/publicCatalog.js";
import { checkImage, safeSharp } from "../../shared/imageCheck.js";
import { getPrimaryAppOrigin } from "../../config/appOrigin.js";
import { joinTenantNames, signaturesForManager } from "../mail/quittancePdf.js";
import { noopSocketAccess, type SocketAccess } from "../../infra/socket.js";
import { alertUnreachableOwners, quittanceOwnerCopies, type MailService, type QuittanceMailPayload } from "../mail/mail.service.js";
import { assertMailQueueRoom } from "../mail/mailOutbox.js";
import { AppError } from "../../shared/http.js";
import { DEFAULT_PAGE, PUBLIC_REVIEWS_PAGE_SIZE, type Page } from "../../shared/pagination.js";
import { currentEstablishmentId } from "../../shared/establishmentContext.js";
import { isMonthlyBackofficeRole, type AppRole } from "../../shared/roles.js";
import { CITY_OUT_OF_SCOPE_MESSAGE, resolveL2Commune } from "../../shared/communes.js";
import { distanceThermesKm } from "../../shared/thermes.js";
import { prisma } from "../../infra/db.js";
import { hashPassword, hashRandomGuestPassword, normalizeEmail } from "../../shared/password.js";
import { assertStayRange, parseStayDate } from "../../shared/stayDates.js";
import type { AssignManagerBody, CreateDirectoryOwnerBody, CreateDirectoryTenantBody, CreateEstablishmentBody, CreateManagerBody, CreateMonthlyTenantBody, CreateOwnerBody, NewAccountBody, PublicEstablishmentQuery, SendAccountConfirmationBody, SendMonthlyQuittanceBody, UpdateDirectoryOwnerBody, UpdateDirectoryTenantBody, UpdateEstablishmentBody, UpdateMonthlyTenantBody, UpdateOwnerBody } from "./establishment.dto.js";
import type { PrismaEstablishmentRepository } from "./establishment.repository.js";

function parisTodayYmd(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Paris",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());
}

function ymdUtc(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function parseYmd(ymd: string): Date {
  return new Date(`${ymd}T00:00:00.000Z`);
}

function monthKey(ymd: string): string {
  return ymd.slice(0, 7);
}

function addMonths(yearMonth: string, delta: number): string {
  const year = Number(yearMonth.slice(0, 4));
  const month = Number(yearMonth.slice(5, 7));
  const date = new Date(Date.UTC(year, month - 1 + delta, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

function displayName(firstName: string, lastName: string): string {
  return `${firstName} ${lastName}`.trim();
}

function ownerLegal(body: { address: string; isCompany: boolean; companyName: string }) {
  const companyName = body.companyName.trim();
  if (body.isCompany && !companyName) throw new AppError("COMPANY_NAME_REQUIRED", 400);
  return {
    address: body.address.trim() || null,
    isCompany: body.isCompany,
    companyName: body.isCompany ? companyName : null
  };
}

/** Conflit d’unicité Prisma (e-mail de compte ou lien déjà pris). */
function isUniqueConflict(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code: unknown }).code === "P2002";
}

function summarizeDescription(text: string, max = 180): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const space = cut.lastIndexOf(" ");
  const base = space > 40 ? cut.slice(0, space) : cut;
  return `${base.trimEnd()}…`;
}

function publicEquipments(values: string[] | null | undefined): string[] {
  return (values ?? []).map((value) => value.trim()).filter(Boolean);
}

function normalizePlace(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+et environs$/, "")
    .trim();
}

function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function publicPriceFrom(
  rentalKind: "FURNISHED_TOURISM" | "UNFURNISHED_MONTHLY",
  monthlyRentCents: number,
  seasonal: FromPrice | null | undefined
): FromPrice | null {
  if (rentalKind === "UNFURNISHED_MONTHLY") {
    return monthlyRentCents > 0 ? { amountCents: monthlyRentCents, period: "MONTH" } : null;
  }
  return seasonal ?? null;
}

/**
 * Transition manuelle refusée tant qu’un rétablissement automatique est attendu.
 * `from` borne les états d’origine : un rétablissement survenu après la lecture
 * de l’appelant ne doit pas être écrasé par la transition.
 */
async function transitionUnlessRestorable(
  id: string,
  publicationStatus: "PENDING_REVIEW" | "HIDDEN",
  from?: Array<"DRAFT" | "PENDING_REVIEW" | "HIDDEN">
) {
  const { count } = await prisma.establishment.updateMany({
    where: {
      id,
      archivedAt: null,
      hiddenForUnpaid: false,
      identityRestoreStatus: null,
      ...(from ? { publicationStatus: { in: from } } : {})
    },
    data: { publicationStatus, isVisible: false, restoreVisible: null, ...CLEARED_UNPAID }
  });
  if (count) return;
  const row = await prisma.establishment.findUnique({
    where: { id },
    select: { archivedAt: true, hiddenForUnpaid: true, publicationStatus: true, identityRestoreStatus: true }
  });
  if (!row) throw new AppError("NOT_FOUND", 404);
  if (row.archivedAt) throw archivedError();
  if (row.hiddenForUnpaid || row.identityRestoreStatus != null) {
    throw new AppError(
      "RESTORE_PENDING",
      409,
      row.hiddenForUnpaid
        ? "Ce logement est masqué pour impayé. Il retrouvera automatiquement son état précédent après le règlement de l’abonnement."
        : "Ce logement est masqué en attendant la vérification d’identité. Il retrouvera automatiquement son état précédent après cette vérification."
    );
  }
  if (row.publicationStatus === "PUBLISHED") throw new AppError("ALREADY_PUBLISHED", 409);
  if (row.publicationStatus === "PENDING_WITHDRAWAL") {
    throw new AppError(
      "WITHDRAWAL_PENDING",
      409,
      "Ce logement est en attente de retrait. Il reste visible et réservable jusqu’à la décision de l’admin."
    );
  }
  throw new AppError("RESTORE_PENDING", 409, "Ce logement est en attente de rétablissement automatique.");
}

const archivedError = () => new AppError("ESTABLISHMENT_ARCHIVED", 409, "Ce logement est archivé. Désarchivez-le d’abord.");

function accountView(user: { id: string; email: string; profileName: string | null; phone: string | null; role: AppRole } | null) {
  if (!user) return null;
  return { id: user.id, email: user.email, profileName: user.profileName ?? "", phone: user.phone ?? "", role: user.role };
}

export class EstablishmentService {
  constructor(
    private readonly establishments: PrismaEstablishmentRepository,
    private readonly mail: MailService,
    private readonly sockets: SocketAccess = noopSocketAccess,
    private readonly storage?: ObjectStorage
  ) {}

  async list(userId: string, role: AppRole) {
    const [rows, active, signedRows] = await Promise.all([
      this.establishments.listForAdmin(userId, role),
      this.establishments.activeId(userId),
      this.establishments.ownerIdsWithSignature()
    ]);
    const signed = new Set(signedRows.map((row) => row.id));
    const activeId = active?.activeEstablishmentId ?? null;
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      slug: row.slug,
      maxGuests: row.maxGuests,
      rentalKind: row.rentalKind,
      tenants:
        role === "MANAGER"
          ? []
          : row.monthlyTenants.map((tenant) => ({
              id: tenant.id,
              name: tenant.name,
              email: tenant.email,
              phone: tenant.phone,
              formerAddress: tenant.formerAddress
            })),
      ...(role === "MANAGER"
        ? {}
        : { monthlyRentCents: row.monthlyRentCents, monthlyChargesCents: row.monthlyChargesCents }),
      owners: row.owners.map((link) => ({
        id: link.owner.id,
        firstName: link.owner.firstName,
        lastName: link.owner.lastName,
        email: role === "MANAGER" ? null : link.owner.email,
        phone: role === "MANAGER" ? null : link.owner.phone,
        address: role === "MANAGER" ? null : link.owner.address,
        isCompany: link.owner.isCompany,
        companyName: link.owner.companyName,
        hasSignature: signed.has(link.owner.id)
      })),
      address: row.settings?.address ?? null,
      city: row.settings?.city ?? "",
      latitude: row.settings?.latitude ?? null,
      longitude: row.settings?.longitude ?? null,
      studioName: row.settings?.studioName ?? row.name,
      description: row.description,
      descriptionEn: row.descriptionEn,
      cancellationPolicyEn: row.cancellationPolicyEn,
      summary: summarizeDescription(row.description),
      summaryEn: row.descriptionEn?.trim() ? summarizeDescription(row.descriptionEn) : "",
      coverMediaId: row.coverMediaId,
      coverUrl: (() => {
        const chosen = row.coverMedia?.isPublished && row.coverMedia.type === "image" ? row.coverMedia.id : null;
        const coverId = chosen ?? row.portfolioMedia[0]?.id ?? null;
        return coverId ? `/api/public/media/${coverId}?variant=thumb` : null;
      })(),
      ringImages: (() => {
        const chosen = row.coverMedia?.isPublished && row.coverMedia.type === "image" ? row.coverMedia.id : null;
        const imageIds = [
          ...(chosen ? [chosen] : []),
          ...row.portfolioMedia.map((image) => image.id).filter((id) => id !== chosen)
        ].slice(0, 8);
        return imageIds.map((id) => `/api/public/media/${id}?variant=thumb`);
      })(),
      isVisible: row.isVisible,
      publicationStatus: row.publicationStatus,
      archivedAt: row.archivedAt,
      hiddenForIdentity: row.identityRestoreStatus != null,
      tourismRegistrationNumber: row.tourismRegistrationNumber,
      petsAllowed: row.petsAllowed,
      smokingAllowed: row.smokingAllowed,
      partiesAllowed: row.partiesAllowed,
      pmrAccessible: row.pmrAccessible,
      cancellationPolicy: row.cancellationPolicy,
      depositCents: row.depositCents,
      depositReturnDays: row.depositReturnDays,
      active: row.id === activeId
    }));
  }

  async listPublicCards(query: PublicEstablishmentQuery = {}, kind: "seasonal" | "monthly" = "seasonal") {
    const fromDate = new Date(`${parisTodayYmd()}T00:00:00.000Z`);
    const place = query.place?.trim();
    const needle = place ? normalizePlace(place) : null;
    let range: { start: Date; end: Date } | null = null;
    if (kind === "seasonal" && (query.arrival || query.departure)) {
      if (!query.arrival || !query.departure) throw new AppError("INVALID_RANGE", 400);
      const start = parseStayDate(query.arrival, "INVALID_START");
      const end = parseStayDate(query.departure, "INVALID_END");
      assertStayRange(start, end);
      range = { start, end };
    }
    const [allCities, nightMins, unavailable] = await Promise.all([
      this.establishments.listPublicCities(kind),
      kind === "seasonal" ? fromPrices(prisma, fromDate) : new Map<string, FromPrice | null>(),
      range ? this.establishments.listUnavailableEstablishmentIds(range.start, range.end) : []
    ]);
    const cities = allCities.filter((city) => resolveL2Commune(city) && (needle === null || normalizePlace(city) === needle));
    const filtered = await this.establishments.listPublicCards(kind, {
      settings: { is: { city: { in: cities } } },
      ...(query.travelers ? { maxGuests: { gte: Number(query.travelers) } } : {}),
      ...(query.pmr ? { pmrAccessible: true } : {}),
      ...(unavailable.length ? { id: { notIn: unavailable } } : {})
    });
    const stays: Map<string, StayCheck> | null = range
      ? await checkStays(prisma, filtered.map((row) => row.id), range.start, range.end)
      : null;
    const cards = filtered.map((row) => ({ ...this.toPublicCard(row, nightMins.get(row.id)), ...(stays ? { stay: stays.get(row.id) } : {}) }));
    cards.sort((a, b) => Number(b.stay?.bookable ?? true) - Number(a.stay?.bookable ?? true));
    if (query.nearThermes) {
      cards.sort((a, b) => (a.distanceThermesKm ?? Number.POSITIVE_INFINITY) - (b.distanceThermesKm ?? Number.POSITIVE_INFINITY));
    }
    return cards;
  }

  async getPublicBySlug(slug: string) {
    const row = await this.establishments.findPublicBySlug(slug);
    if (!row || !resolveL2Commune(row.settings?.city)) throw new AppError("NOT_FOUND", 404);
    const fromDate = new Date(`${parisTodayYmd()}T00:00:00.000Z`);
    const minNight = (await fromPrices(prisma, fromDate, row.id)).get(row.id);
    return {
      ...this.toPublicCard(row, minNight),
      description: row.description,
      descriptionEn: row.descriptionEn,
      cancellationPolicyEn: row.cancellationPolicyEn,
      reviews: await this.publicReviews(row.id),
      reviewsTotal: await prisma.review.count({ where: { establishmentId: row.id, status: "PUBLISHED" } })
    };
  }

  async listPublicReviews(slug: string, page: Page) {
    const row = await this.establishments.findPublicBySlug(slug);
    if (!row || !resolveL2Commune(row.settings?.city)) throw new AppError("NOT_FOUND", 404);
    return this.publicReviews(row.id, page);
  }

  private async publicReviews(establishmentId: string, page: Page = { take: PUBLIC_REVIEWS_PAGE_SIZE, skip: 0 }) {
    const { prisma } = await import("../../infra/db.js");
    const rows = await prisma.review.findMany({
      where: { establishmentId, status: "PUBLISHED" },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      ...page,
      select: { rating: true, body: true, ownerReply: true, createdAt: true }
    });
    return rows.map((row) => ({
      rating: row.rating,
      body: row.body,
      ownerReply: row.ownerReply,
      createdAt: row.createdAt.toISOString()
    }));
  }

  async publicSitemapXml() {
    const rows = (await this.establishments.listVisibleSlugs()).filter((row) =>
      Boolean(resolveL2Commune(row.settings?.city))
    );
    const urls = [
      "https://www.balaruc.fr/",
      "https://www.balaruc.fr/infos-pratiques",
      ...rows.map((row) => `https://www.balaruc.fr/logement/${encodeURIComponent(row.slug)}`)
    ];
    const body = urls
      .map((loc) => `  <url><loc>${escapeXml(loc)}</loc></url>`)
      .join("\n");
    return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`;
  }

  private toPublicCard(
    row: {
      id: string;
      slug: string;
      name: string;
      rentalKind: "FURNISHED_TOURISM" | "UNFURNISHED_MONTHLY";
      description: string;
      maxGuests: number | null;
      monthlyRentCents: number;
      monthlyChargesCents?: number;
      pmrAccessible?: boolean;
      petsAllowed?: boolean | null;
      smokingAllowed?: boolean | null;
      partiesAllowed?: boolean | null;
      cancellationPolicy?: string;
      descriptionEn?: string;
      cancellationPolicyEn?: string;
      depositCents?: number | null;
      depositReturnDays?: number | null;
      tourismRegistrationNumber?: string | null;
      settings: {
        city: string | null;
        address: string | null;
        latitude: number | null;
        longitude: number | null;
        surfaceM2: number | null;
        equipments: string[];
        minNights?: number;
        checkInTime?: string | null;
        checkOutTime?: string | null;
      } | null;
      coverMedia: { id: string; type: string; isPublished: boolean } | null;
      portfolioMedia: Array<{ id: string }>;
    },
    minNightCents: FromPrice | null | undefined
  ) {
    const chosen = row.coverMedia?.isPublished && row.coverMedia.type === "image" ? row.coverMedia.id : null;
    const coverId = chosen ?? row.portfolioMedia[0]?.id ?? null;
    const imageIds = [
      ...(chosen ? [chosen] : []),
      ...row.portfolioMedia.map((image) => image.id).filter((id) => id !== chosen)
    ].slice(0, 8);
    return {
      id: row.id,
      slug: row.slug,
      name: row.name,
      rentalKind: row.rentalKind,
      summary: summarizeDescription(row.description),
      summaryEn: row.descriptionEn?.trim() ? summarizeDescription(row.descriptionEn) : "",
      city: row.settings?.city?.trim() ?? "",
      // Adresse exacte et GPS précis jamais publics : commune et distance indicative seulement.
      distanceThermesKm: distanceThermesKm(row.settings?.latitude, row.settings?.longitude),
      surfaceM2: row.settings?.surfaceM2 ?? null,
      maxGuests: row.maxGuests,
      pmrAccessible: Boolean(row.pmrAccessible),
      petsAllowed: row.petsAllowed ?? null,
      smokingAllowed: row.smokingAllowed ?? null,
      partiesAllowed: row.partiesAllowed ?? null,
      cancellationPolicy: row.cancellationPolicy ?? "",
      descriptionEn: row.descriptionEn ?? "",
      cancellationPolicyEn: row.cancellationPolicyEn ?? "",
      depositCents: row.depositCents ?? null,
      depositReturnDays: row.depositReturnDays ?? null,
      tourismRegistrationNumber: row.tourismRegistrationNumber ?? null,
      minNights: row.settings?.minNights ?? 1,
      checkInTime: row.settings?.checkInTime ?? null,
      checkOutTime: row.settings?.checkOutTime ?? null,
      equipments: publicEquipments(row.settings?.equipments),
      priceFrom: publicPriceFrom(row.rentalKind, row.monthlyRentCents, minNightCents),
      ...(row.rentalKind === "UNFURNISHED_MONTHLY" ? { monthlyChargesCents: row.monthlyChargesCents ?? 0 } : {}),
      coverUrl: coverId ? `/api/public/media/${coverId}?variant=thumb` : null,
      ringImages: imageIds.map((id) => `/api/public/media/${id}?variant=thumb`)
    };
  }

  async publishedImages(userId: string, role: AppRole, establishmentId: string) {
    const existing = await this.establishments.findForAdmin(establishmentId, userId, role);
    if (!existing) throw new AppError("NOT_FOUND", 404);
    const images = await this.establishments.listPublishedImages(establishmentId);
    return images.map((image) => ({
      id: image.id,
      title: image.title,
      thumbUrl: `/api/public/media/${image.id}?variant=thumb`
    }));
  }

  private assertAdmin(role: AppRole) {
    if (role !== "ADMIN") throw new AppError("FORBIDDEN", 403);
  }

  private async scopedEstablishmentIds(userId: string, role: AppRole): Promise<string[] | undefined> {
    if (role === "ADMIN") return undefined;
    const rows = await this.establishments.listForAdmin(userId, role);
    return rows.map((row) => row.id);
  }

  async assertManagerAccess(userId: string, role: AppRole, establishmentId: string) {
    const establishment = await this.establishments.findForAdmin(establishmentId, userId, role);
    if (!establishment) throw new AppError("NOT_FOUND", 404);
    return establishment;
  }

  private async assertOwnerInScope(userId: string, role: AppRole, ownerId: string) {
    const owner = await this.establishments.findOwner(ownerId);
    if (!owner) throw new AppError("NOT_FOUND", 404);
    if (role === "ADMIN") return owner;
    const ids = (await this.scopedEstablishmentIds(userId, role)) ?? [];
    if (!owner.establishments.some((link) => ids.includes(link.establishmentId))) {
      throw new AppError("NOT_FOUND", 404);
    }
    return owner;
  }

  /** D3/P5 : chacun gère sa fiche ; une fiche tierce seulement sans compte, non vérifiée et limitée à son périmètre. */
  private async assertCanManageOwner(
    userId: string,
    role: AppRole,
    owner: { userId: string | null; identityVerifiedAt: Date | null; establishments: Array<{ establishmentId: string }> }
  ) {
    if (role === "ADMIN" || owner.userId === userId) return;
    const ids = (await this.scopedEstablishmentIds(userId, role)) ?? [];
    if (owner.userId || owner.identityVerifiedAt || owner.establishments.some((l) => !ids.includes(l.establishmentId))) {
      throw new AppError("CO_OWNER_PROTECTED", 403);
    }
  }

  private async assertOwnSignature(userId: string, role: AppRole, ownerId: string) {
    const owner = await this.establishments.findOwner(ownerId);
    if (!owner) throw new AppError("NOT_FOUND", 404);
    if (role === "MANAGER") throw new AppError("FORBIDDEN", 403);
    if (role === "ADMIN") return owner;
    if (owner.userId !== userId) throw new AppError("FORBIDDEN", 403);
    return owner;
  }

  private assertNoAccountMutation(
    role: AppRole,
    account: unknown,
    nextUserId?: string,
    currentUserId?: string | null
  ) {
    if (role === "ADMIN") return;
    if (account) throw new AppError("FORBIDDEN", 403);
    if (nextUserId !== undefined && (nextUserId.trim() || null) !== (currentUserId ?? null)) {
      throw new AppError("FORBIDDEN", 403);
    }
  }

  async listOwners(userId: string, role: AppRole) {
    const rows = await this.establishments.listOwners(await this.scopedEstablishmentIds(userId, role));
    return rows.map((owner) => ({
      id: owner.id,
      firstName: owner.firstName,
      lastName: owner.lastName,
      email: role === "MANAGER" ? null : owner.email,
      phone: role === "MANAGER" ? null : owner.phone,
      establishments: owner.establishments.map((link) => ({
        id: link.establishment.id,
        name: link.establishment.name
      }))
    }));
  }

  /** Être simple membre d’un logement ne permet pas d’en modifier les propriétaires. */
  private async assertOwnsTarget(userId: string, establishmentId: string) {
    if (!(await prisma.establishmentOwner.count({ where: { establishmentId, owner: { userId } } }))) {
      throw new AppError("FORBIDDEN", 403, "Seul un propriétaire de ce logement ou l’administrateur peut y rattacher un propriétaire.");
    }
  }

  async createOwner(userId: string, role: AppRole, body: CreateOwnerBody) {
    if (role === "MANAGER") throw new AppError("FORBIDDEN", 403);
    if (role !== "ADMIN") await this.assertOwnsTarget(userId, currentEstablishmentId());
    const owner = await this.establishments.createOwner({
      firstName: body.firstName.trim(),
      lastName: body.lastName.trim(),
      email: body.email?.trim() || null,
      phone: body.phone?.trim() || null
    });
    if (role !== "ADMIN") {
      await this.establishments.attachOwner(currentEstablishmentId(), owner.id);
    }
    return { id: owner.id, firstName: owner.firstName, lastName: owner.lastName, email: owner.email, phone: owner.phone, establishments: [] };
  }

  async updateOwner(userId: string, role: AppRole, ownerId: string, body: UpdateOwnerBody) {
    if (role === "MANAGER") throw new AppError("FORBIDDEN", 403);
    await this.assertCanManageOwner(userId, role, await this.assertOwnerInScope(userId, role, ownerId));
    const owner = await this.establishments.updateOwner(ownerId, {
      firstName: body.firstName.trim(),
      lastName: body.lastName.trim(),
      email: body.email.trim() || null,
      phone: body.phone.trim() || null
    });
    return { id: owner.id, firstName: owner.firstName, lastName: owner.lastName, email: owner.email, phone: owner.phone };
  }

  directoryPage(userId: string, role: AppRole, page: Page, terms: string[] = []) {
    return this.directory(userId, role, page, terms);
  }

  async directory(userId: string, role: AppRole, page: Page = DEFAULT_PAGE, terms: string[] = []) {
    const [owners, tenants, users, monthlyEstablishments] = await this.establishments.listDirectory(
      await this.scopedEstablishmentIds(userId, role),
      page,
      role === "MANAGER",
      terms
    );
    const [signedRows, managerRows] = await Promise.all([
      this.establishments.ownerIdsWithSignature(owners.map((owner) => owner.id)),
      role === "ADMIN" ? this.establishments.listManagers(page) : Promise.resolve([])
    ]);
    const visibleTenants = role === "MANAGER" ? [] : tenants;
    const visibleUsers = users;
    const signed = new Set(signedRows.map((row) => row.id));
    const year = subscriptionYear();
    // En décembre, l’année suivante peut être réglée d’avance, une fois l’année en cours soldée.
    const shown = subscriptionYearsToPrepare(new Date()).at(-1)!;
    const settled = new Set<string>();
    const subscriptions =
      role === "ADMIN"
        ? await prisma.ownerSubscription.findMany({
            where: { ownerId: { in: owners.map((owner) => owner.id) }, OR: [{ year: { gte: year, lte: shown } }, { year: { lt: shown }, status: { in: ["DUE", "OVERDUE", "HIDDEN"] } }] },
            orderBy: { year: "desc" },
            select: { ownerId: true, year: true, status: true }
          })
        : [];
    const open = subscriptions.filter((row) => {
      const keep = row.year === shown || !["FREE", "PAID"].includes(row.status);
      if (!keep) settled.add(row.ownerId);
      return keep;
    });
    const subscriptionByOwner = new Map(open.map((row) => [row.ownerId, row]));
    const fallback = (ownerId: string) => (initialSubscriptionStatus(year) === "DUE" && !settled.has(ownerId) ? year : shown);
    return {
      owners: owners.map((owner) => ({
        id: owner.id,
        firstName: owner.firstName,
        lastName: owner.lastName,
        email: role === "MANAGER" ? "" : (owner.email ?? ""),
        phone: role === "MANAGER" ? "" : (owner.phone ?? ""),
        address: role === "MANAGER" ? "" : (owner.address ?? ""),
        isCompany: owner.isCompany,
        companyName: owner.companyName ?? "",
        establishments: owner.establishments.map((link) => ({ id: link.establishment.id, name: link.establishment.name })),
        hasSignature: signed.has(owner.id),
        user: role === "MANAGER" ? null : accountView(owner.user),
        ...(role === "ADMIN"
          ? {
              subscription: subscriptionByOwner.get(owner.id) ?? {
                year: fallback(owner.id),
                status: initialSubscriptionStatus(fallback(owner.id))
              }
            }
          : {})
      })),
      tenants: visibleTenants.map((tenant) => ({
        id: tenant.id,
        establishmentId: tenant.establishmentId,
        establishmentName: tenant.establishment.name,
        firstName: tenant.firstName,
        lastName: tenant.lastName || tenant.name,
        email: tenant.email ?? "",
        phone: tenant.phone ?? "",
        formerAddress: tenant.formerAddress ?? "",
        visaNumber: tenant.visaNumber ?? "",
        nationality: tenant.nationality ?? "",
        birthDate: tenant.birthDate ? ymdUtc(tenant.birthDate) : "",
        leaseStart: ymdUtc(tenant.leaseStart ?? tenant.createdAt),
        user: accountView(tenant.user)
      })),
      users: visibleUsers.map((user) => ({
        id: user.id,
        email: user.email,
        profileName: user.profileName ?? "",
        phone: user.phone ?? "",
        role: user.role,
        isGuest: user.isGuest
      })),
      establishments: monthlyEstablishments,
      managers: managerRows.map((manager) => ({
        id: manager.id,
        email: manager.email,
        profileName: manager.profileName ?? "",
        phone: manager.phone ?? "",
        establishments: manager.memberships.map((link) => ({
          id: link.establishment.id,
          name: link.establishment.name
        }))
      }))
    };
  }

  private async assertUserLink(userId: string, kind: "owner" | "tenant", currentId: string) {
    if (kind === "owner") {
      const taken = await this.establishments.findOwnerUserLink(userId);
      if (taken && taken.id !== currentId) throw new AppError("USER_ALREADY_LINKED", 409);
      return;
    }
    const taken = await this.establishments.findTenantUserLink(userId);
    if (taken && taken.id !== currentId) throw new AppError("USER_ALREADY_LINKED", 409);
  }

  private async saveAccount(userId: string, account: NonNullable<UpdateDirectoryOwnerBody["account"]>) {
    const existing = await this.establishments.findUserRole(userId);
    if (!existing) throw new AppError("NOT_FOUND", 404);
    if (existing.role === "ADMIN" && account.role !== "ADMIN") {
      const admins = await this.establishments.countAdmins();
      if (admins <= 1) throw new AppError("LAST_ADMIN", 409);
    }
    await assertEmailFree(account.email, userId);
    try {
      await this.establishments.updateUserAccount(userId, {
        email: normalizeEmail(account.email),
        profileName: account.profileName.trim() || null,
        phone: account.phone.trim() || null,
        role: account.role,
        invalidateSessions: existing.role !== account.role || Boolean(account.password),
        ...(account.password ? { passwordHash: await hashPassword(account.password) } : {})
      });
      if (existing.role !== account.role || account.password) await this.sockets.refreshUser(userId);
    } catch (error: unknown) {
      if (isUniqueConflict(error)) throw new AppError("EMAIL_TAKEN", 409);
      throw error;
    }
  }

  async updateDirectoryOwner(actorId: string, role: AppRole, ownerId: string, body: UpdateDirectoryOwnerBody) {
    if (role === "MANAGER") throw new AppError("FORBIDDEN", 403);
    const existing = await this.assertOwnerInScope(actorId, role, ownerId);
    this.assertNoAccountMutation(role, body.account, body.userId, existing.userId);
    await this.assertCanManageOwner(actorId, role, existing);
    const userId = body.userId.trim() || null;
    if (userId) await this.assertUserLink(userId, "owner", ownerId);
    try {
      await this.establishments.updateDirectoryOwner(ownerId, {
        firstName: body.firstName.trim(),
        lastName: body.lastName.trim(),
        email: body.email.trim() || null,
        phone: body.phone.trim() || null,
        ...ownerLegal(body),
        userId
      });
    } catch (error: unknown) {
      if (isUniqueConflict(error)) throw new AppError("USER_ALREADY_LINKED", 409);
      throw error;
    }
    if (userId && body.account) await this.saveAccount(userId, body.account);
    if (existing.userId && existing.userId !== userId) {
      await this.establishments.revokeOwnerUserAccess(ownerId, existing.userId);
      await this.sockets.refreshUser(existing.userId);
    }
    if (userId) await this.establishments.ensureOwnerMemberships(ownerId, userId);
    return this.directory(actorId, role);
  }

  async updateDirectoryTenant(actorId: string, role: AppRole, tenantId: string, body: UpdateDirectoryTenantBody) {
    if (role === "MANAGER") throw new AppError("FORBIDDEN", 403);
    const existing = await this.establishments.findTenantById(tenantId);
    if (!existing) throw new AppError("NOT_FOUND", 404);
    await this.assertManagerAccess(actorId, role, existing.establishmentId);
    await this.assertManagerAccess(actorId, role, body.establishmentId);
    const tenantAccount = await this.establishments.findTenantAccount(tenantId);
    this.assertNoAccountMutation(role, body.account, body.userId, tenantAccount?.user?.id ?? null);
    const establishment = await this.establishments.findEstablishment(body.establishmentId);
    if (!establishment || establishment.rentalKind !== "UNFURNISHED_MONTHLY") throw new AppError("NOT_MONTHLY_RENTAL", 409);
    const userId = body.userId.trim() || null;
    if (userId) await this.assertUserLink(userId, "tenant", tenantId);
    const firstName = body.firstName.trim();
    const lastName = body.lastName.trim();
    try {
      await this.establishments.updateDirectoryTenant(tenantId, {
        name: displayName(firstName, lastName),
        firstName,
        lastName,
        formerAddress: body.formerAddress.trim() || null,
        phone: body.phone.trim() || null,
        email: body.email.trim() || null,
        visaNumber: body.visaNumber.trim() || null,
        nationality: body.nationality.trim() || null,
        birthDate: body.birthDate ? parseYmd(body.birthDate) : null,
        leaseStart: parseYmd(body.leaseStart),
        establishmentId: body.establishmentId,
        userId
      });
    } catch (error: unknown) {
      if (isUniqueConflict(error)) throw new AppError("USER_ALREADY_LINKED", 409);
      throw error;
    }
    if (userId && body.account) await this.saveAccount(userId, body.account);
    return this.directory(actorId, role);
  }

  private async accountRecord(account: NewAccountBody) {
    await assertEmailFree(account.email);
    return {
      email: normalizeEmail(account.email),
      passwordHash: await hashRandomGuestPassword(),
      profileName: account.profileName.trim() || null,
      phone: account.phone.trim() || null,
      role: account.role,
      mustSetPassword: true
    };
  }

  /** Envoie uniquement un lien d’activation à usage unique. Aucun mot de passe n’est transmis. */
  private async deliverAccountAccess(userId: string, email: string, name: string) {
    let rollback: (() => Promise<void>) | undefined;
    try {
      // File pleine : l’ancien lien reste valable.
      await assertMailQueueRoom("account-confirmation", undefined, email);
      // Renvoi demandé par un gestionnaire du compte : l’ancien lien est révoqué.
      const issued = await issueSetupLink(userId, 72 * 60 * 60 * 1000, { rotate: true });
      rollback = issued.rollback;
      const token = issued.token;
      const setupUrl = `${getPrimaryAppOrigin()}/choisir-mot-de-passe?token=${token}`;
      await this.mail.sendAccountConfirmation({ to: email, name, setupUrl, event: randomUUID() });
      return { ok: true as const, to: email };
    } catch (error: unknown) {
      await rollback?.().catch(() => {});
      const message = error instanceof Error ? error.message : "";
      return {
        ok: false as const,
        error: message === "MAIL_DISABLED" ? ("MAIL_DISABLED" as const) : ("MAIL_SEND_FAILED" as const)
      };
    }
  }

  private async withAccountMail<T extends { userId: string | null }>(
    actorId: string,
    role: AppRole,
    created: T,
    access: { email: string; name: string } | null
  ) {
    const directory = await this.directory(actorId, role);
    if (!access || !created.userId) return directory;
    const mail = await this.deliverAccountAccess(created.userId, access.email, access.name);
    return { ...directory, mail };
  }

  async createDirectoryOwner(actorId: string, role: AppRole, body: CreateDirectoryOwnerBody) {
    if (role === "MANAGER") throw new AppError("FORBIDDEN", 403);
    if (body.account) this.assertAdmin(role);
    if (role !== "ADMIN") await this.assertOwnsTarget(actorId, currentEstablishmentId());
    const built = body.account ? await this.accountRecord(body.account) : null;
    let created;
    try {
      created = await this.establishments.createDirectoryOwner({
        firstName: body.firstName.trim(),
        lastName: body.lastName.trim(),
        email: body.email.trim() || null,
        phone: body.phone.trim() || null,
        ...ownerLegal(body),
        user: built
      });
    } catch (error: unknown) {
      if (isUniqueConflict(error)) throw new AppError("EMAIL_TAKEN", 409);
      throw error;
    }
    if (role !== "ADMIN") {
      await this.establishments.attachOwner(currentEstablishmentId(), created.id);
    }
    return this.withAccountMail(
      actorId,
      role,
      created,
      built ? { email: built.email, name: displayName(body.firstName, body.lastName) } : null
    );
  }

  async createDirectoryTenant(actorId: string, role: AppRole, body: CreateDirectoryTenantBody) {
    if (role === "MANAGER") throw new AppError("FORBIDDEN", 403);
    if (body.account) this.assertAdmin(role);
    await this.assertManagerAccess(actorId, role, body.establishmentId);
    const establishment = await this.establishments.findEstablishment(body.establishmentId);
    if (!establishment || establishment.rentalKind !== "UNFURNISHED_MONTHLY") throw new AppError("NOT_MONTHLY_RENTAL", 409);
    const firstName = body.firstName.trim();
    const lastName = body.lastName.trim();
    const built = body.account ? await this.accountRecord(body.account) : null;
    let created;
    try {
      created = await this.establishments.createDirectoryTenant({
        name: displayName(firstName, lastName),
        firstName,
        lastName,
        email: body.email.trim() || null,
        phone: body.phone.trim() || null,
        establishmentId: body.establishmentId,
        leaseStart: parseYmd(body.leaseStart),
        user: built
      });
    } catch (error: unknown) {
      if (isUniqueConflict(error)) throw new AppError("EMAIL_TAKEN", 409);
      throw error;
    }
    return this.withAccountMail(
      actorId,
      role,
      created,
      built ? { email: built.email, name: displayName(firstName, lastName) } : null
    );
  }

  async createOwnerAccount(actorId: string, role: AppRole, ownerId: string, account: NewAccountBody) {
    this.assertAdmin(role);
    const owner = await this.establishments.findOwnerAccount(ownerId);
    if (!owner) throw new AppError("NOT_FOUND", 404);
    if (owner.user) throw new AppError("ACCOUNT_EXISTS", 409);
    const built = await this.accountRecord(account);
    let created;
    try {
      created = await this.establishments.createAccountForOwner(ownerId, built);
    } catch (error: unknown) {
      if (isUniqueConflict(error)) throw new AppError("EMAIL_TAKEN", 409);
      throw error;
    }
    await this.establishments.ensureOwnerMemberships(ownerId, created.id);
    const directory = await this.directory(actorId, role);
    const mail = await this.deliverAccountAccess(created.id, created.email, displayName(owner.firstName, owner.lastName));
    return { ...directory, mail };
  }

  async createManager(actorId: string, role: AppRole, body: CreateManagerBody) {
    this.assertAdmin(role);
    const establishmentIds = [...new Set(body.establishmentIds)];
    const found = await this.establishments.findEstablishmentsByIds(establishmentIds);
    if (found.length !== establishmentIds.length) throw new AppError("NOT_FOUND", 404);
    await assertEmailFree(body.email);
    let created;
    try {
      created = await this.establishments.createManagerUser({
        email: normalizeEmail(body.email),
        passwordHash: await hashRandomGuestPassword(),
        profileName: body.profileName.trim() || null,
        phone: body.phone.trim() || null
      });
    } catch (error: unknown) {
      if (isUniqueConflict(error)) throw new AppError("EMAIL_TAKEN", 409);
      throw error;
    }
    await this.establishments.replaceManagerMemberships(created.id, establishmentIds);
    await this.establishments.activate(created.id, establishmentIds[0]!);
    const directory = await this.directory(actorId, role);
    const mail = await this.deliverAccountAccess(
      created.id,
      created.email,
      body.profileName.trim() || created.email
    );
    return { ...directory, mail };
  }

  async assignManager(actorId: string, role: AppRole, managerId: string, body: AssignManagerBody) {
    this.assertAdmin(role);
    const existing = await this.establishments.findUserRole(managerId);
    if (!existing || existing.role !== "MANAGER") throw new AppError("NOT_FOUND", 404);
    const establishmentIds = [...new Set(body.establishmentIds)];
    if (establishmentIds.length) {
      const found = await this.establishments.findEstablishmentsByIds(establishmentIds);
      if (found.length !== establishmentIds.length) throw new AppError("NOT_FOUND", 404);
    }
    await this.establishments.replaceManagerMemberships(managerId, establishmentIds);
    await this.sockets.refreshUser(managerId);
    return this.directory(actorId, role);
  }

  async createTenantAccount(actorId: string, role: AppRole, tenantId: string, account: NewAccountBody) {
    this.assertAdmin(role);
    const tenant = await this.establishments.findTenantAccount(tenantId);
    if (!tenant) throw new AppError("NOT_FOUND", 404);
    if (tenant.user) throw new AppError("ACCOUNT_EXISTS", 409);
    const built = await this.accountRecord(account);
    let created;
    try {
      created = await this.establishments.createAccountForTenant(tenantId, built);
    } catch (error: unknown) {
      if (isUniqueConflict(error)) throw new AppError("EMAIL_TAKEN", 409);
      throw error;
    }
    const directory = await this.directory(actorId, role);
    const name = displayName(tenant.firstName, tenant.lastName) || tenant.name;
    const mail = await this.deliverAccountAccess(created.id, created.email, name);
    return { ...directory, mail };
  }

  async sendOwnerConfirmation(ownerId: string, body: SendAccountConfirmationBody) {
    void body;
    const owner = await this.establishments.findOwnerAccount(ownerId);
    if (!owner) throw new AppError("NOT_FOUND", 404);
    return this.sendConfirmation(owner.user, displayName(owner.firstName, owner.lastName));
  }

  async sendTenantConfirmation(tenantId: string, body: SendAccountConfirmationBody) {
    void body;
    const tenant = await this.establishments.findTenantAccount(tenantId);
    if (!tenant) throw new AppError("NOT_FOUND", 404);
    const name = displayName(tenant.firstName, tenant.lastName) || tenant.name;
    return this.sendConfirmation(tenant.user, name);
  }

  private async sendConfirmation(user: { id: string; email: string } | null, name: string) {
    if (!user?.email) throw new AppError("NO_ACCOUNT", 400);
    const result = await this.deliverAccountAccess(user.id, user.email, name);
    if (!result.ok) throw new AppError(result.error, result.error === "MAIL_DISABLED" ? 503 : 502);
    return { ok: true as const, to: result.to };
  }

  async deleteOwner(userId: string, role: AppRole, ownerId: string) {
    if (role === "MANAGER") throw new AppError("FORBIDDEN", 403);
    const owner = await this.assertOwnerInScope(userId, role, ownerId);
    if (role !== "ADMIN") {
      const ids = (await this.scopedEstablishmentIds(userId, role)) ?? [];
      if (owner.establishments.some((link) => !ids.includes(link.establishmentId))) {
        throw new AppError("FORBIDDEN", 403);
      }
      await this.assertCanManageOwner(userId, role, owner);
    }
    if ((await this.establishments.countQuittancesForOwner(ownerId)) > 0) throw new AppError("QUITTANCE_LINKED", 409);
    for (const link of owner.establishments) {
      const count = await this.establishments.countOwners(link.establishmentId);
      if (count <= 1) throw new AppError("LAST_OWNER", 409);
      if (owner.identityVerifiedAt) {
        const orphaned = await prisma.establishment.count({
          where: {
            id: link.establishmentId,
            publicationStatus: { in: ["PUBLISHED", "PENDING_WITHDRAWAL"] },
            owners: { none: { ownerId: { not: ownerId }, owner: { identityVerifiedAt: { not: null } } } }
          }
        });
        if (orphaned) throw new AppError("LAST_VERIFIED_OWNER", 409);
      }
    }
    for (const link of owner.establishments) {
      await this.establishments.detachOwner(link.establishmentId, ownerId);
    }
    await this.establishments.deleteOwner(ownerId);
    if (owner.userId) await this.sockets.refreshUser(owner.userId);
    return { ok: true as const };
  }

  async attachOwner(userId: string, role: AppRole, establishmentId: string, ownerId: string) {
    if (role === "MANAGER") throw new AppError("FORBIDDEN", 403);
    const establishment = await this.establishments.findForAdmin(establishmentId, userId, role);
    if (!establishment) throw new AppError("FORBIDDEN", 403);
    const owner = await this.establishments.findOwner(ownerId);
    if (!owner) throw new AppError("NOT_FOUND", 404);
    if (role !== "ADMIN") {
      const ids = (await this.scopedEstablishmentIds(userId, role)) ?? [];
      const linkedHere = owner.establishments.some((link) => ids.includes(link.establishmentId));
      if (!linkedHere) throw new AppError("NOT_FOUND", 404);
      await this.assertCanManageOwner(userId, role, owner);
      await this.assertOwnsTarget(userId, establishmentId);
    }
    const existing = await this.establishments.findOwnerLink(establishmentId, ownerId);
    if (existing) throw new AppError("ALREADY_OWNER", 409);
    await prisma.$transaction(async (tx) => {
      await this.establishments.attachOwner(establishmentId, ownerId, tx);
      // Un impayé entrant masque un logement publié ; un vérifié entrant peut
      // rétablir une attente identité, ou lui faire passer la main à l’impayé.
      await hideRestorable(tx, { id: establishmentId, owners: { some: UNPAID_OWNER } }, "unpaid");
      await restoreHidden(tx, { id: establishmentId });
    });
    return { ok: true as const };
  }

  async detachOwner(userId: string, role: AppRole, establishmentId: string, ownerId: string) {
    if (role === "MANAGER") throw new AppError("FORBIDDEN", 403);
    const establishment = await this.establishments.findForAdmin(establishmentId, userId, role);
    if (!establishment) throw new AppError("FORBIDDEN", 403);
    const existing = await this.establishments.findOwnerLink(establishmentId, ownerId);
    if (!existing) throw new AppError("NOT_FOUND", 404);
    const target = await this.establishments.findOwner(ownerId);
    if (target) await this.assertCanManageOwner(userId, role, target);
    const count = await this.establishments.countOwners(establishmentId);
    if (count <= 1) throw new AppError("LAST_OWNER", 409);
    await this.establishments.detachOwner(establishmentId, ownerId);
    const detached = await this.establishments.findOwner(ownerId);
    if (detached?.userId) await this.sockets.refreshUser(detached.userId);
    return { ok: true as const };
  }

  async create(userId: string, role: AppRole, body: CreateEstablishmentBody) {
    if (role === "MANAGER") throw new AppError("FORBIDDEN", 403);
    const created = await this.establishments.createForAdmin(userId, body.name, body.rentalKind);
    await this.establishments.activate(userId, created.id);
    return { id: created.id, name: created.name, rentalKind: created.rentalKind, active: true };
  }

  async update(userId: string, role: AppRole, establishmentId: string, body: UpdateEstablishmentBody) {
    const scoped = await this.establishments.findForAdmin(establishmentId, userId, role);
    if (!scoped) throw new AppError("FORBIDDEN", 403);
    // Gardes et écritures sous verrou de ligne, sur l’état relu : une attente de
    // rétablissement née après le contrôle de périmètre verrouille encore la fiche.
    const updated = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Establishment" WHERE id = ${establishmentId} FOR UPDATE`;
      const existing = await tx.establishment.findUnique({ where: { id: establishmentId } });
      if (!existing) throw new AppError("NOT_FOUND", 404);
      if (body.rentalKind && body.rentalKind !== existing.rentalKind && effectivePublic(existing)) {
        throw new AppError(
          "RENTAL_KIND_LOCKED",
          409,
          "Un logement publié ne peut pas changer de type de location sans retrait validé par l’admin."
        );
      }
      if (body.rentalKind === "FURNISHED_TOURISM" && existing.rentalKind !== "FURNISHED_TOURISM") {
        const tenants = await tx.monthlyTenant.count({ where: { establishmentId } });
        if (tenants > 0) throw new AppError("HAS_TENANTS", 409);
      }
      if (role === "MANAGER") {
        if (
          body.tenantName !== undefined ||
          body.tenantEmail !== undefined ||
          body.monthlyRentCents !== undefined ||
          body.monthlyChargesCents !== undefined
        ) {
          throw new AppError("FORBIDDEN", 403);
        }
      }
      const coverMediaId = body.coverMediaId;
      if (coverMediaId) {
        const image = await tx.portfolioMedia.findFirst({
          where: { id: coverMediaId, establishmentId, isPublished: true, type: "image" },
          select: { id: true }
        });
        if (!image) throw new AppError("COVER_NOT_FOUND", 400);
      }
      if (body.isVisible !== undefined && role !== "ADMIN") throw new AppError("FORBIDDEN", 403);
      if (body.isVisible && existing.archivedAt) throw archivedError();
      if (
        body.isVisible === false &&
        (existing.publicationStatus === "PUBLISHED" || existing.publicationStatus === "PENDING_WITHDRAWAL")
      ) {
        throw new AppError(
          "WITHDRAWAL_REQUIRED",
          409,
          "Un logement publié ne peut devenir invisible qu’après validation du retrait par l’admin."
        );
      }
      let city = body.city;
      if (body.city !== undefined) {
        const trimmed = body.city.trim();
        if (!trimmed) {
          if (effectivePublic(existing)) {
            throw new AppError("CITY_OUT_OF_SCOPE", 400, CITY_OUT_OF_SCOPE_MESSAGE);
          }
          city = "";
        } else {
          const resolved = resolveL2Commune(trimmed);
          if (!resolved) throw new AppError("CITY_OUT_OF_SCOPE", 400, CITY_OUT_OF_SCOPE_MESSAGE);
          city = resolved;
        }
      }
      if (guardsEmptyFields(existing)) {
        const { cancellationPolicy, maxGuests, petsAllowed, smokingAllowed, partiesAllowed } = body;
        assertNotEmptied(existing, { cancellationPolicy, maxGuests, petsAllowed, smokingAllowed, partiesAllowed }, body.acceptEmpty);
      }
      const row = await tx.establishment.update({
        where: { id: establishmentId },
        data: {
          name: body.name?.trim(),
          rentalKind: body.rentalKind,
          tenantName: body.tenantName === undefined ? undefined : body.tenantName?.trim() || null,
          tenantEmail: body.tenantEmail === undefined ? undefined : body.tenantEmail?.trim() || null,
          monthlyRentCents: body.monthlyRentCents,
          monthlyChargesCents: body.monthlyChargesCents,
          description: body.description === undefined ? undefined : body.description.trim(),
          descriptionEn: body.descriptionEn === undefined ? undefined : body.descriptionEn.trim(),
          cancellationPolicyEn: body.cancellationPolicyEn === undefined ? undefined : body.cancellationPolicyEn.trim(),
          coverMediaId,
          isVisible: role === "ADMIN" ? body.isVisible : undefined,
          maxGuests: body.maxGuests,
          tourismRegistrationNumber: body.tourismRegistrationNumber,
          petsAllowed: body.petsAllowed,
          smokingAllowed: body.smokingAllowed,
          partiesAllowed: body.partiesAllowed,
          pmrAccessible: body.pmrAccessible,
          cancellationPolicy: body.cancellationPolicy,
          depositCents: body.depositCents,
          depositReturnDays: body.depositReturnDays
        }
      });
      if (body.name !== undefined || body.address !== undefined || body.city !== undefined) {
        const identity = {
          ...(body.name !== undefined ? { studioName: body.name.trim() } : {}),
          ...(body.address !== undefined ? { address: body.address.trim() || null } : {}),
          ...(body.city !== undefined ? { city: (city ?? "").trim() || null } : {})
        };
        await tx.siteSettings.upsert({
          where: { establishmentId },
          update: identity,
          create: {
            establishmentId,
            studioName: identity.studioName ?? "Établissement",
            address: identity.address ?? null,
            city: identity.city ?? null,
            equipments: []
          }
        });
      }
      return row;
    });
    if (role !== "ADMIN") {
      const envMail = this.mail;
      envMail.notifyNotice({
        to: (await import("../../config/env.js")).getEnv().ADMIN_EMAIL,
        subject: `Fiche modifiée : ${updated.name}`,
        text: `Le propriétaire a modifié la fiche « ${updated.name} ». La publication reste inchangée.`
      });
    }
    return {
      id: updated.id,
      rentalKind: updated.rentalKind,
      ...(role === "MANAGER"
        ? {}
        : {
            tenantName: updated.tenantName,
            tenantEmail: updated.tenantEmail,
            monthlyRentCents: updated.monthlyRentCents,
            monthlyChargesCents: updated.monthlyChargesCents
          }),
      isVisible: updated.isVisible,
      publicationStatus: updated.publicationStatus,
      maxGuests: updated.maxGuests,
      slug: updated.slug
    };
  }

  async requestPublication(userId: string, role: AppRole, establishmentId: string) {
    const existing = await this.establishments.findForAdmin(establishmentId, userId, role);
    if (!existing) throw new AppError("NOT_FOUND", 404);
    if (existing.archivedAt) throw archivedError();
    if (existing.publicationStatus === "PUBLISHED") throw new AppError("ALREADY_PUBLISHED", 409);
    if (existing.publicationStatus === "PENDING_WITHDRAWAL") {
      throw new AppError(
        "WITHDRAWAL_PENDING",
        409,
        "Ce logement est en attente de retrait. Il reste visible et réservable jusqu’à la décision de l’admin."
      );
    }
    await transitionUnlessRestorable(establishmentId, "PENDING_REVIEW", ["DRAFT", "PENDING_REVIEW", "HIDDEN"]);
    return { ok: true as const, publicationStatus: "PENDING_REVIEW" as const };
  }

  async publish(userId: string, role: AppRole, establishmentId: string, acceptEmpty: string[] = []) {
    this.assertAdmin(role);
    const existing = await this.establishments.findForAdmin(establishmentId, userId, role);
    if (!existing) throw new AppError("NOT_FOUND", 404);
    if (existing.archivedAt) throw archivedError();
    const photos = await this.establishments.countPublishedPhotos(establishmentId);
    const priced =
      existing.rentalKind === "UNFURNISHED_MONTHLY"
        ? existing.monthlyRentCents > 0
        : Boolean(await this.establishments.hasPricedNight(establishmentId));
    if (photos < 1 || !priced || !existing.description.trim()) throw new AppError("LISTING_INCOMPLETE", 409);
    const settings = await prisma.siteSettings.findUnique({ where: { establishmentId } });
    const canonicalCity = resolveL2Commune(settings?.city);
    if (!canonicalCity) throw new AppError("CITY_OUT_OF_SCOPE", 400, CITY_OUT_OF_SCOPE_MESSAGE);
    if (settings && settings.city !== canonicalCity) {
      await prisma.siteSettings.update({ where: { establishmentId }, data: { city: canonicalCity } });
    }
    if (!(await this.establishments.ownersIdentityReady(establishmentId))) throw new AppError("IDENTITY_NOT_VERIFIED", 409);
    const unpaid = () => new AppError("SUBSCRIPTION_UNPAID", 409, "Un abonnement impayé bloque la publication de ce logement. Enregistrez d’abord le règlement.");
    if (await prisma.establishmentOwner.count({ where: { establishmentId, ...UNPAID_OWNER } })) throw unpaid();
    // L4 autorise à compléter plus tard : un champ vide doit seulement être assumé.
    if (existing.rentalKind === "FURNISHED_TOURISM") {
      assertEmptyAccepted(emptyListingFields({ ...existing, checkInTime: settings?.checkInTime, checkOutTime: settings?.checkOutTime }), acceptEmpty);
    }
    const done = await prisma.establishment.updateMany({
      where: { id: establishmentId, archivedAt: null, owners: { none: UNPAID_OWNER } },
      data: { publicationStatus: "PUBLISHED", isVisible: true, identityRestoreStatus: null, restoreVisible: null, hiddenForUnpaid: false, unpaidRestoreStatus: null }
    });
    if (done.count === 0) throw unpaid();
    return { ok: true as const, publicationStatus: "PUBLISHED" as const, isVisible: true };
  }

  async requestWithdrawal(userId: string, role: AppRole, establishmentId: string) {
    const existing = await this.establishments.findForAdmin(establishmentId, userId, role);
    if (!existing) throw new AppError("NOT_FOUND", 404);
    if (existing.publicationStatus !== "PUBLISHED") throw new AppError("NOT_PUBLISHED", 409);
    await this.establishments.updateForAdmin(establishmentId, { publicationStatus: "PENDING_WITHDRAWAL" });
    return { ok: true as const, publicationStatus: "PENDING_WITHDRAWAL" as const };
  }

  async approveWithdrawal(userId: string, role: AppRole, establishmentId: string) {
    this.assertAdmin(role);
    const existing = await this.establishments.findForAdmin(establishmentId, userId, role);
    if (!existing) throw new AppError("NOT_FOUND", 404);
    if (existing.archivedAt) throw archivedError();
    await transitionUnlessRestorable(establishmentId, "HIDDEN");
    return { ok: true as const, publicationStatus: "HIDDEN" as const };
  }

  async verifyOwnerIdentity(role: AppRole, ownerId: string) {
    this.assertAdmin(role);
    const owner = await this.establishments.findOwner(ownerId);
    if (!owner) throw new AppError("NOT_FOUND", 404);
    await this.establishments.markOwnerIdentity(ownerId);
    await prisma.$transaction((tx) => restoreHidden(tx, { owners: { some: { ownerId } }, identityRestoreStatus: { not: null } }));
    return { ok: true as const };
  }

  /** Établissement mensuel accessible au propriétaire ou à l’admin (M1). */
  private async requireMonthly(userId: string, role: AppRole, establishmentId: string) {
    if (!isMonthlyBackofficeRole(role)) throw new AppError("FORBIDDEN", 403);
    const establishment = await this.establishments.findForAdmin(establishmentId, userId, role);
    if (!establishment) throw new AppError("FORBIDDEN", 403);
    if (establishment.rentalKind !== "UNFURNISHED_MONTHLY") throw new AppError("NOT_MONTHLY_RENTAL", 409);
    return establishment;
  }

  async createTenant(userId: string, role: AppRole, establishmentId: string, body: CreateMonthlyTenantBody) {
    await this.requireMonthly(userId, role, establishmentId);
    const trimmed = body.name.trim();
    const space = trimmed.indexOf(" ");
    const firstName = space > 0 ? trimmed.slice(0, space) : "";
    const lastName = space > 0 ? trimmed.slice(space + 1).trim() : trimmed;
    const today = parisTodayYmd();
    return this.establishments.createTenant(establishmentId, {
      name: trimmed,
      firstName,
      lastName,
      email: body.email?.trim() || null,
      phone: body.phone?.trim() || null,
      leaseStart: parseYmd(`${today.slice(0, 7)}-01`)
    });
  }

  async tenantFile(userId: string, role: AppRole, establishmentId: string, tenantId: string) {
    const establishment = await this.requireMonthly(userId, role, establishmentId);
    const tenant = await this.establishments.findTenant(establishmentId, tenantId);
    if (!tenant) throw new AppError("NOT_FOUND", 404);
    const dueCents = establishment.monthlyRentCents + establishment.monthlyChargesCents;
    const leaseKey = monthKey(ymdUtc(tenant.leaseStart ?? tenant.createdAt));
    const endKey = monthKey(parisTodayYmd());
    const windowStart = addMonths(endKey, -47);
    const startKey = leaseKey > windowStart ? leaseKey : windowStart;
    const byMonth = new Map(tenant.receipts.map((receipt) => [monthKey(ymdUtc(receipt.periodFrom)), receipt]));
    const months: Array<{
      month: string;
      status: "paid" | "partial" | "unpaid";
      dueCents: number;
      receivedCents: number;
      balanceCents: number;
      receiptId: string | null;
    }> = [];
    if (startKey <= endKey) {
      for (let cursor = startKey, guard = 0; cursor <= endKey && guard < 48; cursor = addMonths(cursor, 1), guard += 1) {
        const receipt = byMonth.get(cursor);
        if (!receipt) {
          months.push({
            month: cursor,
            status: "unpaid",
            dueCents,
            receivedCents: 0,
            balanceCents: dueCents,
            receiptId: null
          });
          continue;
        }
        const monthDue = receipt.rentCents + receipt.chargesCents;
        const balance = Math.max(0, monthDue - receipt.receivedCents);
        months.push({
          month: cursor,
          status: monthDue > 0 && receipt.receivedCents >= monthDue ? "paid" : receipt.receivedCents > 0 ? "partial" : "unpaid",
          dueCents: monthDue,
          receivedCents: receipt.receivedCents,
          balanceCents: balance,
          receiptId: receipt.id
        });
      }
    }
    return {
      tenant: {
        id: tenant.id,
        name: tenant.name,
        firstName: tenant.firstName,
        lastName: tenant.lastName || tenant.name,
        email: tenant.email,
        phone: tenant.phone,
        formerAddress: tenant.formerAddress,
        visaNumber: tenant.visaNumber,
        nationality: tenant.nationality,
        birthDate: tenant.birthDate ? ymdUtc(tenant.birthDate) : "",
        leaseStart: ymdUtc(tenant.leaseStart ?? tenant.createdAt)
      },
      months: months.reverse()
    };
  }

  async updateTenant(userId: string, role: AppRole, establishmentId: string, tenantId: string, body: UpdateMonthlyTenantBody) {
    await this.requireMonthly(userId, role, establishmentId);
    const existing = await this.establishments.findTenant(establishmentId, tenantId);
    if (!existing) throw new AppError("NOT_FOUND", 404);
    const firstName = body.firstName.trim();
    const lastName = body.lastName.trim();
    const updated = await this.establishments.updateTenant(establishmentId, tenantId, {
      name: displayName(firstName, lastName),
      firstName,
      lastName,
      formerAddress: body.formerAddress.trim() || null,
      phone: body.phone.trim() || null,
      email: body.email.trim() || null,
      visaNumber: body.visaNumber.trim() || null,
      nationality: body.nationality.trim() || null,
      birthDate: body.birthDate ? parseYmd(body.birthDate) : null,
      leaseStart: parseYmd(body.leaseStart)
    });
    if (updated.count === 0) throw new AppError("NOT_FOUND", 404);
    return this.tenantFile(userId, role, establishmentId, tenantId);
  }

  async deleteTenant(userId: string, role: AppRole, establishmentId: string, tenantId: string) {
    await this.requireMonthly(userId, role, establishmentId);
    if ((await this.establishments.countQuittancesForTenant(tenantId)) > 0) throw new AppError("QUITTANCE_LINKED", 409);
    const removed = await this.establishments.deleteTenant(establishmentId, tenantId);
    if (removed.count === 0) throw new AppError("NOT_FOUND", 404);
    return { ok: true as const };
  }

  async remove(userId: string, role: AppRole, establishmentId: string) {
    if (role === "MANAGER") throw new AppError("FORBIDDEN", 403);
    const existing = await this.establishments.findForAdmin(establishmentId, userId, role);
    if (!existing) throw new AppError("NOT_FOUND", 404);
    if (role !== "ADMIN") {
      if (existing.publicationStatus === "PUBLISHED" || existing.publicationStatus === "PENDING_WITHDRAWAL") {
        throw new AppError("PUBLISHED_DELETE_FORBIDDEN", 403, "Un logement publié ne peut être supprimé qu’après validation du retrait par l’administrateur.");
      }
      if ((await this.establishments.countTraces(establishmentId)) > 0) {
        throw new AppError("ADMIN_DELETE_REQUIRED", 403, "Ce logement a un historique (réservations, avis, locataires, messages). Seul l’administrateur peut l’archiver.");
      }
    }
    if (restorable(existing)) {
      throw new AppError(
        "RESTORE_PENDING",
        409,
        existing.hiddenForUnpaid
          ? "Ce logement est masqué pour impayé. Il retrouvera automatiquement son état précédent après le règlement de l’abonnement ; il ne peut pas être supprimé définitivement avant."
          : existing.identityRestoreStatus
            ? "Ce logement est masqué en attendant la vérification d’identité. Il retrouvera automatiquement son état précédent après cette vérification ; il ne peut pas être supprimé définitivement avant."
            : "Ce logement est archivé depuis un état publié. Désarchivez-le et validez son retrait avant de le supprimer définitivement."
      );
    }
    if (isPublicPublicationStatus(existing.publicationStatus)) {
      throw new AppError("WITHDRAWAL_REQUIRED", 409, "Validez d’abord le retrait de ce logement avant de le supprimer.");
    }
    if ((await this.establishments.countTraces(establishmentId)) > 0) {
      throw new AppError("ARCHIVE_REQUIRED", 409, "Ce logement a un historique à conserver. Archivez-le au lieu de le supprimer.");
    }
    const count = await this.establishments.countEstablishments();
    if (count <= 1) throw new AppError("LAST_ESTABLISHMENT", 409);
    const replacement = await this.establishments.findReplacement(establishmentId);
    if (!replacement) throw new AppError("LAST_ESTABLISHMENT", 409);
    const media = await prisma.portfolioMedia.findMany({ where: { establishmentId }, select: { s3Key: true, thumbS3Key: true } });
    await this.establishments.deleteEstablishment(establishmentId, replacement.id);
    for (const key of media.flatMap((m) => [m.s3Key, m.thumbS3Key])) {
      if (key) if (this.storage) await cleanupObject(this.storage, key);
    }
    return { ok: true as const };
  }

  async setArchived(userId: string, role: AppRole, establishmentId: string, archived: boolean) {
    this.assertAdmin(role);
    const existing = await this.establishments.findForAdmin(establishmentId, userId, role);
    if (!existing) throw new AppError("NOT_FOUND", 404);
    await prisma.$transaction(async (tx) => {
      await lockLodging(tx, establishmentId);
      await tx.$queryRaw`SELECT "id" FROM "Establishment" WHERE "id" = ${establishmentId} FOR UPDATE`;
      const current = await tx.establishment.findUnique({ where: { id: establishmentId } });
      if (!current) throw new AppError("NOT_FOUND", 404);
      if (archived === Boolean(current.archivedAt)) return;
      if (!archived) {
        const status = current.archivedStatus ?? "HIDDEN";
        await tx.establishment.update({
          where: { id: establishmentId },
          data: isPublicPublicationStatus(status)
            ? { archivedAt: null, archivedStatus: null, identityRestoreStatus: status }
            : { archivedAt: null, archivedStatus: null, publicationStatus: status, isVisible: false }
        });
        // Retour en ligne soumis aux mêmes contrôles P1 et T7.
        await restoreHidden(tx, { id: establishmentId });
        return;
      }
      const now = new Date();
      const active = await tx.booking.count({
        where: {
          establishmentId,
          OR: [
            { status: "CONFIRMED", endDate: { gt: now } },
            { status: "PENDING", OR: [{ respondBy: null }, { respondBy: { gt: now } }] }
          ]
        }
      });
      if (active) throw new AppError("ACTIVE_BOOKINGS", 409, "Traitez d’abord les demandes en cours et les séjours à venir avant d’archiver ce logement.");
      await tx.establishment.update({
        where: { id: establishmentId },
        data: {
          archivedAt: now,
          archivedStatus: current.publicationStatus,
          publicationStatus: "HIDDEN",
          isVisible: false,
          ...(isPublicPublicationStatus(current.publicationStatus) ? { restoreVisible: current.isVisible } : {})
        }
      });
    });
    return { ok: true as const };
  }

  async activate(userId: string, role: AppRole, establishmentId: string) {
    const establishment = await this.establishments.findForAdmin(establishmentId, userId, role);
    if (!establishment) throw new AppError("NOT_FOUND", 404);
    await this.establishments.activate(userId, establishmentId);
    return { ok: true as const, id: establishmentId };
  }

  async sendMonthlyQuittance(
    userId: string,
    role: AppRole,
    body: SendMonthlyQuittanceBody,
    extraAttachments: Array<{ filename: string; content: Buffer; contentType: string }> = []
  ) {
    const active = await this.establishments.activeId(userId);
    if (!isMonthlyBackofficeRole(role)) throw new AppError("FORBIDDEN", 403);
    const establishmentId = body.establishmentId || active?.activeEstablishmentId;
    if (!establishmentId) throw new AppError("NO_ESTABLISHMENT", 503);
    const establishment = await this.establishments.findForAdmin(establishmentId, userId, role);
    if (!establishment) throw new AppError("NOT_FOUND", 404);
    if (establishment.rentalKind !== "UNFURNISHED_MONTHLY") throw new AppError("NOT_MONTHLY_RENTAL", 409);
    const owners = await this.establishments.listOwnerContacts(establishmentId);
    const ownerIds = [...new Set(owners.map((link) => link.owner.id))];
    if (ownerIds.length < 1) throw new AppError("OWNERS_REQUIRED", 409);
    const signatures = signaturesForManager(
      owners.map((link) => link.owner),
      userId,
      role
    );

    const issue = async (spec: {
      tenantIds: string[];
      recipients: Array<{ email: string; name: string }>;
      occupants: Array<{ name: string; email?: string; phone?: string; address?: string }>;
      tenantName: string;
      rentCents: number;
      chargesCents: number;
      receivedCents: number;
      emailsByTenant: Map<string, string>;
    }) => {
      const primary = spec.recipients[0];
      if (!primary) throw new AppError("NO_GUEST_EMAIL", 400);
      const blocked = new Set(spec.recipients.map((person) => person.email.toLowerCase()));
    const copies = quittanceOwnerCopies(owners.map((link) => link.owner), primary.email, body.bailleurEmail).filter(
        (copy) => !blocked.has(copy.email.toLowerCase())
      );
      await this.dispatchMonthlyQuittance({
        establishmentId,
        ownerIds,
        tenantIds: spec.tenantIds,
        emailsByTenant: spec.emailsByTenant,
        mail: {
          to: primary.email,
          alsoTo: spec.recipients.slice(1),
          copies,
          guestName: primary.name,
          bailleurName: body.bailleurName,
          bailleurAddress: body.bailleurAddress,
          bailleurPhone: body.bailleurPhone,
          bailleurEmail: body.bailleurEmail,
          tenantName: spec.tenantName,
          occupants: spec.occupants,
          logement: body.logement,
          periodFrom: body.periodFrom,
          periodTo: body.periodTo,
          rentCents: spec.rentCents,
          chargesCents: spec.chargesCents,
          receivedCents: spec.receivedCents,
          paymentDate: body.paymentDate,
          paymentMethod: body.paymentMethod,
          place: body.place,
          issueDate: body.issueDate,
          feeLines: body.feeLines,
          signatures,
          extraAttachments
        }
      });
      return copies;
    };

    // Destinataires limités aux adresses enregistrées sur les fiches locataires, vérifiés avant tout envoi.
    const requested = body.splitByTenant || body.occupants?.length ? (body.occupants ?? []) : [{ tenantId: body.tenantId, tenantEmail: body.tenantEmail }];
    for (const line of requested) {
      const found = await this.establishments.findTenant(establishmentId, line.tenantId);
      if (!found) throw new AppError("NOT_FOUND", 404);
      const wanted = line.tenantEmail.trim().toLowerCase();
      if (!wanted) continue;
      const known = found.email?.trim().toLowerCase();
      if (!known) throw new AppError("NO_GUEST_EMAIL", 400);
      if (wanted !== known) throw new AppError("QUITTANCE_RECIPIENT", 400);
    }
    if (body.splitByTenant) {
      const lines = body.occupants ?? [];
      if (lines.length < 1) throw new AppError("QUITTANCE_PARTIES_REQUIRED", 409);
      for (const line of lines) {
        if (!line.tenantEmail.trim()) throw new AppError("NO_GUEST_EMAIL", 400);
        if ((line.rentCents ?? 0) + (line.chargesCents ?? 0) <= 0) throw new AppError("QUITTANCE_PARTIES_REQUIRED", 409);
      }
    }
    await alertUnreachableOwners("quittance", owners.map((link) => link.owner), "Copie de quittance", `quittance:${establishmentId}`);

    if (body.splitByTenant) {
      const lines = body.occupants ?? [];
      const sent: string[] = [];
      let ownerEmails: string[] = [];
      for (const line of lines) {
        const found = await this.establishments.findTenant(establishmentId, line.tenantId);
        if (!found) throw new AppError("NOT_FOUND", 404);
        const email = line.tenantEmail.trim();
        const tenantName = line.tenantName.trim();
        if (!email) throw new AppError("NO_GUEST_EMAIL", 400);
        const rentCents = line.rentCents ?? 0;
        const chargesCents = line.chargesCents ?? 0;
        const receivedCents = line.receivedCents ?? 0;
        if (rentCents + chargesCents <= 0) throw new AppError("QUITTANCE_PARTIES_REQUIRED", 409);
        const copies = await issue({
          tenantIds: [line.tenantId],
          recipients: [{ email, name: tenantName }],
          occupants: [{ name: tenantName, email, phone: line.phone?.trim() || undefined, address: found.formerAddress?.trim() || undefined }],
          tenantName,
          rentCents,
          chargesCents,
          receivedCents,
          emailsByTenant: new Map([[line.tenantId, email]])
        });
        sent.push(email);
        ownerEmails = copies.map((copy) => copy.email);
      }
      return { ok: true as const, to: sent.join(", "), owners: ownerEmails };
    }

    const lines = body.occupants?.length
      ? body.occupants
      : [{ tenantId: body.tenantId, tenantName: body.tenantName, tenantEmail: body.tenantEmail, phone: undefined }];
    const known = new Map<string, string>();
    for (const line of lines) {
      const found = await this.establishments.findTenant(establishmentId, line.tenantId);
      if (!found) throw new AppError("NOT_FOUND", 404);
      const address = found.formerAddress?.trim();
      if (address) known.set(line.tenantId, address);
    }
    const recipients = lines
      .filter((line) => line.tenantEmail.trim())
      .map((line) => ({ email: line.tenantEmail.trim(), name: line.tenantName.trim() }));
    if (recipients.length < 1) throw new AppError("NO_GUEST_EMAIL", 400);
    const tenantName = joinTenantNames(lines.map((line) => line.tenantName));
    const copies = await issue({
      tenantIds: [...new Set(lines.map((line) => line.tenantId))],
      recipients,
      occupants: lines.map((line) => ({
        name: line.tenantName.trim(),
        email: line.tenantEmail.trim() || undefined,
        phone: line.phone?.trim() || undefined,
        address: known.get(line.tenantId)
      })),
      tenantName,
      rentCents: body.rentCents,
      chargesCents: body.chargesCents,
      receivedCents: body.receivedCents,
      emailsByTenant: new Map(lines.filter((line) => line.tenantEmail.trim()).map((line) => [line.tenantId, line.tenantEmail.trim()]))
    });
    return { ok: true as const, to: recipients.map((person) => person.email).join(", "), owners: copies.map((copy) => copy.email) };
  }

  async resendReceipt(userId: string, role: AppRole, establishmentId: string, tenantId: string, receiptId: string) {
    await this.requireMonthly(userId, role, establishmentId);
    const tenant = await this.establishments.findTenant(establishmentId, tenantId);
    if (!tenant) throw new AppError("NOT_FOUND", 404);
    const email = tenant.email?.trim();
    if (!email) throw new AppError("NO_GUEST_EMAIL", 400);
    const receipt = await this.establishments.findReceipt(establishmentId, tenantId, receiptId);
    if (!receipt) throw new AppError("NOT_FOUND", 404);
    const owners = await this.establishments.listOwnerContacts(establishmentId);
    const ownerIds = [...new Set(owners.map((link) => link.owner.id))];
    if (ownerIds.length < 1) throw new AppError("OWNERS_REQUIRED", 409);
    const copies = quittanceOwnerCopies(
      owners.map((link) => link.owner),
      email,
      receipt.bailleurEmail
    );
    await alertUnreachableOwners("quittance", owners.map((link) => link.owner), "Copie de quittance", `receipt:${receiptId}`);
    const tenantName = displayName(tenant.firstName, tenant.lastName) || tenant.name;
    await this.dispatchMonthlyQuittance({
      establishmentId,
      ownerIds,
      tenantIds: [tenant.id],
      emailsByTenant: new Map([[tenant.id, email]]),
      mail: {
        to: email,
        copies,
        guestName: tenantName,
        bailleurName: receipt.bailleurName,
        bailleurAddress: receipt.bailleurAddress,
        bailleurPhone: receipt.bailleurPhone,
        bailleurEmail: receipt.bailleurEmail,
        tenantName,
        tenantAddress: tenant.formerAddress?.trim() || undefined,
        logement: receipt.logement,
        periodFrom: ymdUtc(receipt.periodFrom),
        periodTo: ymdUtc(receipt.periodTo),
        rentCents: receipt.rentCents,
        chargesCents: receipt.chargesCents,
        receivedCents: receipt.receivedCents,
        paymentDate: ymdUtc(receipt.paymentDate),
        paymentMethod: receipt.paymentMethod,
        place: receipt.place,
        issueDate: ymdUtc(receipt.issueDate),
        feeLines: [],
        signatures: signaturesForManager(
          owners.map((link) => link.owner),
          userId,
          role
        )
      }
    });
    return { ok: true as const, to: email, owners: copies.map((copy) => copy.email) };
  }

  /** Enregistre la quittance en attente, envoie le mail, puis marque envoyée ou échec. */
  private async dispatchMonthlyQuittance(input: {
    establishmentId: string;
    ownerIds: string[];
    tenantIds: string[];
    emailsByTenant: Map<string, string>;
    mail: QuittanceMailPayload;
  }) {
    const primaryEmail = input.mail.to;
    const recorded = await this.establishments.createQuittance({
      establishmentId: input.establishmentId,
      tenantIds: input.tenantIds,
      ownerIds: input.ownerIds,
      periodFrom: parseYmd(input.mail.periodFrom),
      periodTo: parseYmd(input.mail.periodTo),
      rentCents: input.mail.rentCents,
      chargesCents: input.mail.chargesCents,
      receivedCents: input.mail.receivedCents,
      paymentDate: parseYmd(input.mail.paymentDate),
      paymentMethod: input.mail.paymentMethod,
      place: input.mail.place,
      issueDate: parseYmd(input.mail.issueDate),
      bailleurName: input.mail.bailleurName,
      bailleurAddress: input.mail.bailleurAddress,
      bailleurPhone: input.mail.bailleurPhone,
      bailleurEmail: input.mail.bailleurEmail,
      tenantName: input.mail.tenantName,
      logement: input.mail.logement,
      sentTo: primaryEmail,
      feeLines: input.mail.feeLines,
      status: "PENDING"
    });
    try {
      await this.mail.sendQuittance(input.mail);
    } catch (e: unknown) {
      await this.establishments.markQuittance(recorded.id, "FAILED");
      const name = e instanceof Error ? e.message : "";
      if (name !== "MAIL_DISABLED") {
        const detail = name.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]");
        console.error("[quittance]", detail || "envoi impossible");
      }
      if (name === "MAIL_DISABLED") throw new AppError("MAIL_DISABLED", 503);
      throw new AppError("MAIL_SEND_FAILED", 502);
    }
    await this.establishments.markQuittance(recorded.id, "SENT");
    for (const tenantId of input.tenantIds) {
      await this.establishments.upsertReceipt({
        tenantId,
        establishmentId: input.establishmentId,
        periodFrom: parseYmd(input.mail.periodFrom),
        periodTo: parseYmd(input.mail.periodTo),
        rentCents: input.mail.rentCents,
        chargesCents: input.mail.chargesCents,
        receivedCents: input.mail.receivedCents,
        paymentDate: parseYmd(input.mail.paymentDate),
        paymentMethod: input.mail.paymentMethod,
        place: input.mail.place,
        issueDate: parseYmd(input.mail.issueDate),
        bailleurName: input.mail.bailleurName,
        bailleurAddress: input.mail.bailleurAddress,
        bailleurPhone: input.mail.bailleurPhone,
        bailleurEmail: input.mail.bailleurEmail,
        logement: input.mail.logement,
        sentTo: input.emailsByTenant.get(tenantId) || primaryEmail
      });
    }
  }

  async quittanceSignatures(establishmentId: string, userId: string, role: AppRole) {
    const owners = await this.establishments.listOwnerContacts(establishmentId);
    return signaturesForManager(
      owners.map((link) => link.owner),
      userId,
      role
    );
  }

  async readOwnerSignature(userId: string, role: AppRole, ownerId: string) {
    await this.assertOwnSignature(userId, role, ownerId);
    const row = await this.establishments.findSignature(ownerId);
    if (!row?.signaturePng || row.signaturePng.byteLength === 0) throw new AppError("NOT_FOUND", 404);
    return Buffer.from(row.signaturePng);
  }

  async saveOwnerSignature(userId: string, role: AppRole, ownerId: string, pngDataUrl: string) {
    await this.assertOwnSignature(userId, role, ownerId);
    const match = /^data:image\/png;base64,([A-Za-z0-9+/=\r\n]+)$/.exec(pngDataUrl.trim());
    if (!match) throw new AppError("INVALID_SIGNATURE", 400);
    const png = Buffer.from(match[1], "base64");
    const pngHeader = png.length >= 8 && png[0] === 0x89 && png[1] === 0x50 && png[2] === 0x4e && png[3] === 0x47;
    if (!pngHeader || png.length < 40 || png.length > 500_000) throw new AppError("INVALID_SIGNATURE", 400);
    if ((await checkImage(png, "INVALID_SIGNATURE")) !== "image/png") throw new AppError("INVALID_SIGNATURE", 400);
    await safeSharp(png).stats().catch(() => {
      throw new AppError("INVALID_SIGNATURE", 400);
    });
    await this.establishments.saveSignature(ownerId, png);
    return { hasSignature: true as const };
  }

  async clearOwnerSignature(userId: string, role: AppRole, ownerId: string) {
    await this.assertOwnSignature(userId, role, ownerId);
    await this.establishments.saveSignature(ownerId, null);
    return { hasSignature: false as const };
  }
}
