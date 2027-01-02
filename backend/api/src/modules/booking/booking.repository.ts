import { contains, type BookingFilter, type DateRange } from "../../shared/pagination.js";
import { parisTodayYmd } from "../../shared/parisDate.js";
import { DEFAULT_PAGE, type Page } from "../../shared/pagination.js";
import type { Booking, BookingStatus, Prisma, PrismaClient, User } from "@prisma/client";
import { findUserIdByEmail } from "../../shared/accountLinks.js";
import { AppError } from "../../shared/http.js";
import { currentEstablishmentId } from "../../shared/establishmentContext.js";
import { isExclusionViolation, lockLodging } from "../../shared/lodgingLock.js";

type BookingView = Omit<Booking, "platformImage">;
type DbClient = PrismaClient | Prisma.TransactionClient;

type HiddenClients = { ids: Set<string>; emails: Set<string>; names: Set<string> };
const STATUS_WORDS: Array<[BookingStatus, string]> = [
  ["CONFIRMED", "confirmé confirme confirmed"],
  ["PENDING", "attente pending"],
  ["CANCELLED", "annulé annule cancelled canceled"],
  ["EXPIRED", "expiré expire expired"]
];

function statusWhere(status: BookingStatus): Prisma.BookingWhereInput {
  const now = new Date();
  if (status === "PENDING") return { status, OR: [{ respondBy: null }, { respondBy: { gt: now } }] };
  if (status === "EXPIRED") return { OR: [{ status }, { status: "PENDING", respondBy: { lte: now } }] };
  return { status };
}

function bookingTerm(term: string, hidden?: HiddenClients): Prisma.BookingWhereInput {
  const c = contains(term);
  const person: Prisma.UserWhereInput = { OR: [{ email: c }, { profileName: c }, { phone: c }] };
  const masked: Prisma.UserWhereInput[] = hidden
    ? [
        { id: { in: [...hidden.ids] } },
        ...[...hidden.emails].map((v) => ({ email: { equals: v, mode: "insensitive" as const } })),
        ...[...hidden.names].map((v) => ({ profileName: { not: null, equals: v, mode: "insensitive" as const } }))
      ]
    : [];
  const or: Prisma.BookingWhereInput[] = [
    { id: c }, { notes: c }, { equipment: c },
    { user: masked.length ? { AND: [person, { NOT: { OR: masked } }] } : person }
  ];
  for (const [status, words] of STATUS_WORDS) if (term.length > 2 && words.includes(term.toLowerCase())) or.push(statusWhere(status));
  const fr = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(term);
  const iso = fr ? `${fr[3]}-${fr[2]}-${fr[1]}` : /^\d{4}-\d{2}-\d{2}$/.test(term) ? term : "";
  const day = iso ? new Date(`${iso}T00:00:00Z`) : null;
  if (day && !Number.isNaN(day.getTime())) {
    const range = { gte: day, lt: new Date(day.getTime() + 86_400_000) };
    or.push({ startDate: range }, { endDate: range });
  }
  return { OR: or };
}

export interface BookingRepository {
  withLodgingLock<T>(fn: (bookings: BookingRepository) => Promise<T>): Promise<T>;
  findDayConfigByDate(date: Date): Promise<{ arrivalAllowed: boolean; departureAllowed: boolean } | null>;
  findOverlappingBooking(start: Date, end: Date, excludeId?: string): Promise<{ id: string } | null>;
  findOverlappingBlock(start: Date, end: Date): Promise<{ id: string } | null>;
  findUserByEmailInsensitive(email: string): Promise<User | null>;
  findUserByPhone(phone: string): Promise<User | null>;
  findUserById(id: string): Promise<User | null>;
  listClients(): Promise<
    Array<{
      id: string;
      email: string;
      profileName: string | null;
      firstName: string | null;
      lastName: string | null;
      phone: string | null;
      residenceAddress: string | null;
    }>
  >;
  createUser(data: {
    email: string;
    passwordHash: string;
    profileName: string;
    firstName?: string | null;
    lastName?: string | null;
    phone: string;
    isGuest: boolean;
    residenceAddress?: string | null;
    preferredLocale?: "fr" | "en";
  }): Promise<User>;
  updateUser(id: string, data: Record<string, unknown>): Promise<User>;
  findSettings(): Promise<{ bookingAutoConfirm: boolean; minNights: number; maintenanceMode: boolean } | null>;
  assertNotArchived(): Promise<void>;
  findLodgingCapacity(): Promise<{ maxGuests: number | null } | null>;
  createBooking(data: {
    userId: string;
    startDate: Date;
    endDate: Date;
    notes?: string;
    equipment?: string;
    platform?: string | null;
    status: BookingStatus;
    ancillaryTotalCents: number;
    ancillarySnapshot: Prisma.InputJsonValue;
    guestCount?: number | null;
    capacityOverflowRequested?: boolean;
    respondBy?: Date | null;
    guestLocale?: "fr" | "en";
  }): Promise<Booking>;
  updateBooking(
    id: string,
    data: {
      startDate: Date;
      endDate: Date;
      notes: string | null;
      platform: string | null;
      clearPlatformImage: boolean;
    }
  ): Promise<void>;
  findOrCreateConversation(clientId: string): Promise<{ id: string }>;
  createMessage(data: { conversationId: string; senderId: string; body: string; bookingId?: string }): Promise<unknown>;
  deleteBooking(id: string): Promise<void>;
  touchConversation(id: string): Promise<void>;
  findPlatformImage(id: string): Promise<{ platformImage: Uint8Array | null; platformImageType: string | null } | null>;
  savePlatformImage(id: string, image: Uint8Array, contentType: string): Promise<void>;
  findByUser(userId: string, page?: Page): Promise<Array<Omit<BookingView, "priceDecisionTokenHash" | "extensionTokenHash"> & { establishment: { name: string; depositCents: number | null } }>>;
  findAllWithUser(page?: Page, range?: DateRange, filter?: BookingFilter, hidden?: HiddenClients): Promise<
    Array<BookingView & { user: { email: string; profileName: string | null; phone: string | null } }>
  >;
  updateStatus(id: string, status: BookingStatus): Promise<Booking>;
  findByIdWithUser(id: string): Promise<
    | (BookingView & {
        user: {
          id: string;
          email: string;
          profileName: string | null;
          firstName: string | null;
          lastName: string | null;
          phone: string | null;
          residenceAddress: string | null;
          preferredLocale: "fr" | "en";
        };
      })
    | null
  >;
  listOwnerContacts(): Promise<
    Array<{ owner: { id: string; userId: string | null; email: string | null; firstName: string; lastName: string; isCompany: boolean; signaturePng: Uint8Array | null } }>
  >;
}

function rethrowOverlap(error: unknown): never {
  if (isExclusionViolation(error)) throw new AppError("DATES_UNAVAILABLE", 409);
  throw error;
}

export class PrismaBookingRepository implements BookingRepository {
  constructor(private readonly prisma: DbClient) {}

  async withLodgingLock<T>(fn: (bookings: BookingRepository) => Promise<T>): Promise<T> {
    if (!("$transaction" in this.prisma)) return fn(this);
    return this.prisma.$transaction(async (tx) => {
      await lockLodging(tx, currentEstablishmentId());
      return fn(new PrismaBookingRepository(tx));
    });
  }

  findDayConfigByDate(date: Date) {
    return this.prisma.dayConfig
      .findUnique({
        where: { establishmentId_date: { establishmentId: currentEstablishmentId(), date } }
      })
      .catch(() => null);
  }

  findOverlappingBooking(start: Date, end: Date, excludeId?: string) {
    return this.prisma.booking.findFirst({
      where: {
        establishmentId: currentEstablishmentId(),
        ...(excludeId ? { id: { not: excludeId } } : {}),
        status: "CONFIRMED",
        startDate: { lt: end },
        endDate: { gt: start }
      },
      select: { id: true }
    });
  }

  findOverlappingBlock(start: Date, end: Date) {
    return this.prisma.calendarBlock.findFirst({
      where: { establishmentId: currentEstablishmentId(), startDate: { lt: end }, endDate: { gt: start } },
      select: { id: true }
    });
  }

  async findUserByEmailInsensitive(email: string) {
    const id = await findUserIdByEmail(email, this.prisma);
    return id ? this.prisma.user.findUnique({ where: { id } }) : null;
  }

  findUserByPhone(phone: string) {
    return this.prisma.user.findFirst({ where: { phone } }).catch(() => null);
  }

  findUserById(id: string) {
    return this.prisma.user.findUnique({ where: { id } });
  }

  listClients() {
    const establishmentId = currentEstablishmentId();
    return this.prisma.user.findMany({
      where: {
        role: "CLIENT",
        OR: [{ bookings: { some: { establishmentId } } }, { conversation: { some: { establishmentId } } }]
      },
      select: { id: true, email: true, profileName: true, firstName: true, lastName: true, phone: true, residenceAddress: true },
      orderBy: [{ lastName: "asc" }, { firstName: "asc" }, { email: "asc" }]
    });
  }

  createUser(data: {
    email: string;
    passwordHash: string;
    profileName: string;
    firstName?: string | null;
    lastName?: string | null;
    phone: string;
    isGuest: boolean;
    residenceAddress?: string | null;
    preferredLocale?: "fr" | "en";
  }) {
    return this.prisma.user.create({
      data: { ...data, role: "CLIENT" }
    });
  }

  updateUser(id: string, data: Record<string, unknown>) {
    return this.prisma.user.update({ where: { id }, data: data as never });
  }

  async findSettings() {
    const s = await this.prisma.siteSettings.findUnique({
      where: { establishmentId: currentEstablishmentId() }
    });
    return s
      ? { bookingAutoConfirm: s.bookingAutoConfirm, minNights: s.minNights, maintenanceMode: s.maintenanceMode }
      : null;
  }

  /** À appeler sous verrou : l’archivage prend le même. */
  async assertNotArchived() {
    if (await this.prisma.establishment.count({ where: { id: currentEstablishmentId(), archivedAt: { not: null } } })) {
      throw new AppError("ESTABLISHMENT_ARCHIVED", 409, "Ce logement est archivé. Désarchivez-le d’abord.");
    }
  }

  async findLodgingCapacity() {
    return this.prisma.establishment.findUnique({
      where: { id: currentEstablishmentId() },
      select: { maxGuests: true }
    });
  }

  async createBooking(data: {
    userId: string;
    startDate: Date;
    endDate: Date;
    notes?: string;
    equipment?: string;
    platform?: string | null;
    status: BookingStatus;
    ancillaryTotalCents: number;
    ancillarySnapshot: Prisma.InputJsonValue;
    guestCount?: number | null;
    capacityOverflowRequested?: boolean;
    respondBy?: Date | null;
    guestLocale?: "fr" | "en";
  }) {
    await this.assertNotArchived();
    try {
      return await this.prisma.booking.create({ data: { ...data, establishmentId: currentEstablishmentId() } });
    } catch (error) {
      rethrowOverlap(error);
    }
  }

  async updateBooking(
    id: string,
    data: {
      startDate: Date;
      endDate: Date;
      notes: string | null;
      platform: string | null;
      clearPlatformImage: boolean;
    }
  ) {
    const existing = await this.prisma.booking.findFirst({
      where: { id, establishmentId: currentEstablishmentId() },
      select: { id: true }
    });
    if (!existing) throw new AppError("NOT_FOUND", 404);
    try {
      await this.prisma.booking.update({
        where: { id },
        data: {
          startDate: data.startDate,
          endDate: data.endDate,
          notes: data.notes,
          platform: data.platform,
          ...(data.clearPlatformImage ? { platformImage: null, platformImageType: null } : {})
        }
      });
    } catch (error) {
      rethrowOverlap(error);
    }
  }

  async findOrCreateConversation(clientId: string) {
    const establishmentId = currentEstablishmentId();
    return (
      (await this.prisma.conversation.findUnique({
        where: { clientId_establishmentId: { clientId, establishmentId } }
      })) ??
      (await this.prisma.conversation.create({ data: { clientId, establishmentId } }))
    );
  }

  createMessage(data: { conversationId: string; senderId: string; body: string; bookingId?: string }) {
    return this.prisma.message.create({ data });
  }

  async deleteBooking(id: string) {
    const establishmentId = currentEstablishmentId();
    const existing = await this.prisma.booking.findFirst({
      where: { id, establishmentId },
      select: { id: true }
    });
    if (!existing) throw new AppError("NOT_FOUND", 404);

    const run = async (tx: DbClient) => {
      const linked = await tx.message.findMany({
        where: { bookingId: id },
        select: { conversationId: true }
      });
      const conversationIds = [...new Set(linked.map((m) => m.conversationId))];
      await tx.booking.delete({ where: { id } });
      if (!conversationIds.length) return;
      const remaining = await tx.message.groupBy({
        by: ["conversationId"],
        where: { conversationId: { in: conversationIds } },
        _count: { _all: true }
      });
      const stillUsed = new Set(remaining.map((row) => row.conversationId));
      const empty = conversationIds.filter((conversationId) => !stillUsed.has(conversationId));
      if (empty.length) {
        await tx.conversation.deleteMany({ where: { id: { in: empty }, establishmentId } });
      }
    };

    if ("$transaction" in this.prisma) {
      await this.prisma.$transaction(async (tx) => run(tx));
      return;
    }
    await run(this.prisma);
  }

  async touchConversation(id: string) {
    await this.prisma.conversation.update({ where: { id }, data: { updatedAt: new Date() } });
  }

  findPlatformImage(id: string) {
    return this.prisma.booking.findFirst({
      where: { id, establishmentId: currentEstablishmentId() },
      select: { platformImage: true, platformImageType: true }
    });
  }

  async savePlatformImage(id: string, image: Uint8Array, contentType: string) {
    const existing = await this.prisma.booking.findFirst({
      where: { id, establishmentId: currentEstablishmentId() },
      select: { id: true, platform: true }
    });
    if (!existing) throw new AppError("NOT_FOUND", 404);
    if (!existing.platform) throw new AppError("PLATFORM_REQUIRED", 400);
    await this.prisma.booking.update({
      where: { id },
      data: { platformImage: Uint8Array.from(image) as Uint8Array<ArrayBuffer>, platformImageType: contentType }
    });
  }

  findByUser(userId: string, page: Page = DEFAULT_PAGE) {
    return this.prisma.booking.findMany({
      // Toutes les réservations du client, quel que soit le logement visité.
      where: { userId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      ...page,
      omit: { platformImage: true, priceDecisionTokenHash: true, extensionTokenHash: true },
      include: { establishment: { select: { name: true, depositCents: true } } }
    });
  }

  findAllWithUser(page: Page = DEFAULT_PAGE, range?: DateRange, filter: BookingFilter = { terms: [] }, hidden?: HiddenClients) {
    const and: Prisma.BookingWhereInput[] = filter.terms.map((t) => bookingTerm(t, hidden));
    if (filter.status) and.push(statusWhere(filter.status));
    if (filter.started) and.push({ status: "CONFIRMED", startDate: { lte: new Date(`${parisTodayYmd()}T23:59:59Z`) } });
    return this.prisma.booking.findMany({
      where: { establishmentId: currentEstablishmentId(), ...(range ? { startDate: { lt: range.to }, endDate: { gt: range.from } } : {}), ...(and.length ? { AND: and } : {}) },
      orderBy: [filter.started ? { startDate: "desc" } : { createdAt: "desc" }, { id: "desc" }],
      ...page,
      omit: { platformImage: true },
      include: { user: { select: { email: true, profileName: true, phone: true } } }
    });
  }

  async updateStatus(id: string, status: BookingStatus) {
    const existing = await this.prisma.booking.findFirst({
      where: { id, establishmentId: currentEstablishmentId() }
    });
    if (!existing) throw new AppError("NOT_FOUND", 404);
    try {
      return await this.prisma.booking.update({ where: { id }, data: { status } });
    } catch (error) {
      rethrowOverlap(error);
    }
  }

  findByIdWithUser(id: string) {
    return this.prisma.booking.findFirst({
      where: { id, establishmentId: currentEstablishmentId() },
      omit: { platformImage: true },
      include: {
        user: {
          select: { id: true, email: true, profileName: true, firstName: true, lastName: true, phone: true, residenceAddress: true, preferredLocale: true }
        }
      }
    });
  }

  listOwnerContacts() {
    return this.prisma.establishmentOwner.findMany({
      where: { establishmentId: currentEstablishmentId() },
      orderBy: { createdAt: "asc" },
      select: { owner: { select: { id: true, userId: true, email: true, firstName: true, lastName: true, isCompany: true, signaturePng: true } } }
    });
  }
}
