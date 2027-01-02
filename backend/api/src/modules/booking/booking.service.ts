import type { BookingFilter, DateRange } from "../../shared/pagination.js";
import { DEFAULT_PAGE, type Page } from "../../shared/pagination.js";
import { checkImage } from "../../shared/imageCheck.js";
import { sha256 } from "../../shared/secretBox.js";
import { consumeEmailCode, issueEmailCode } from "../../shared/emailProof.js";
import { canonicalMailbox, issueSetupLink } from "../../shared/accountLinks.js";
import { keyedHash } from "../../shared/secretBox.js";
import { assertMailQueueRoom, logMailFailure } from "../mail/mailOutbox.js";
import type { ChatEmitter } from "../../infra/socket.js";
import { AppError } from "../../shared/http.js";
import { hashRandomGuestPassword, hashSetupToken, makeSetupToken, normalizeEmail } from "../../shared/password.js";
import { ancillarySnapshotFromFees, type AncillaryFeeService } from "../ancillaryFee/ancillaryFee.service.js";
import { signaturesForManager } from "../mail/quittancePdf.js";
import { alertUnreachableOwners, quittanceOwnerCopies, type MailService } from "../mail/mail.service.js";
import type { PricingService } from "../pricing/pricing.service.js";
import type { AdminCreateBookingBody, AdminUpdateBookingBody, CreateBookingBody, ProposeBookingBody, PublicBookingRequestBody, SendQuittanceBody, SetBookingStatusBody } from "./booking.dto.js";
import type { BookingRepository } from "./booking.repository.js";
import type { AppRole } from "../../shared/roles.js";
import { nightCount, parisTodayYmd, utcYmd } from "../../shared/parisDate.js";
import { BOOKING_RESPONSE_MS } from "../../shared/publicCatalog.js";
import { requirePublicSeasonalLodging } from "../../shared/publicLodging.js";
import { prisma } from "../../infra/db.js";
import { currentEstablishmentId, runWithEstablishment } from "../../shared/establishmentContext.js";
import { getPrimaryAppOrigin } from "../../config/appOrigin.js";
import { renderRentalContractPdf } from "../mail/rentalContractPdf.js";
import type { ExpectedProposal, PriceProposalBody, PriceProposalDecision } from "./booking.dto.js";
import { parseUiLocale } from "../../shared/uiLocale.js";
import { mailCopy } from "../mail/mailCopy.js";

type Terms = { depositCents: number | null; ancillaryTotalCents: number };

/** Caution applicable : celle acceptée ou figée, sinon celle de la fiche. */
function depositOf(b: { agreedTermsFrozenAt: Date | null; agreedDepositCents: number | null; priceProposalStatus: string }, live: number | null) {
  return b.agreedTermsFrozenAt || b.priceProposalStatus === "ACCEPTED" ? b.agreedDepositCents : live;
}

function assertExpected(expected: ExpectedProposal, priceCents: number | null, start: Date | null, end: Date | null, terms: Terms) {
  if (!expected || expected.depositCents === undefined || expected.ancillaryTotalCents === undefined) throw new AppError("EXPECTED_REQUIRED", 400);
  if (
    expected.priceCents !== priceCents || !start || !end || expected.startDate !== utcYmd(start) || expected.endDate !== utcYmd(end) ||
    expected.depositCents !== terms.depositCents || expected.ancillaryTotalCents !== terms.ancillaryTotalCents
  ) {
    throw new AppError("PROPOSAL_CHANGED", 409);
  }
}

/** Même contenu renvoyé dans l’heure glissante : un seul e-mail. Un renvoi volontaire reste possible plus tard. */
const replayKey = (kind: string, id: string, content: unknown) => `${kind}:${id}:${sha256(JSON.stringify(content))}`;

export class BookingService {
  constructor(
    private readonly bookings: BookingRepository,
    private readonly pricing: PricingService,
    private readonly ancillaryFees: AncillaryFeeService,
    private readonly chatEmitter: ChatEmitter,
    private readonly mail: MailService
  ) {}

  private async buildBookingReservationChatBody(opts: {
    headline: string;
    booking: {
      id: string;
      startDate: Date;
      endDate: Date;
      status: string;
      notes?: string | null;
      equipment?: string | null;
      platform?: string | null;
      ancillaryTotalCents: number;
    };
    feeRows: { label: string; priceCents: number }[];
    guest?: {
      name?: string;
      firstName?: string | null;
      lastName?: string | null;
      email?: string;
      phone?: string;
      residenceAddress?: string | null;
    };
    includePricingEstimate: boolean;
  }): Promise<string> {
    const { headline, booking, feeRows, includePricingEstimate } = opts;
    const lines: string[] = [
      headline,
      `Statut: ${booking.status}`,
      `Période (arrivée → départ): ${booking.startDate.toISOString().slice(0, 10)} → ${booking.endDate.toISOString().slice(0, 10)}`
    ];
    // Aucune donnée personnelle dans le message automatique : le gestionnaire
    // lit la messagerie (D2), les coordonnées restent dans la fiche réservation.
    if (booking.platform?.trim()) lines.push(`Plateforme: ${booking.platform.trim()}`);
    if (booking.notes?.trim()) lines.push(`Message / notes: ${booking.notes.trim()}`);
    if (booking.equipment?.trim()) lines.push(`Équipement / besoins: ${booking.equipment.trim()}`);
    if (booking.ancillaryTotalCents > 0) {
      lines.push(
        `Frais annexes (${(booking.ancillaryTotalCents / 100).toFixed(2)} €): ` +
          feeRows.map((f) => `${f.label} (${(f.priceCents / 100).toFixed(2)} €)`).join(", ")
      );
    } else {
      lines.push("Frais annexes: aucun");
    }
    if (includePricingEstimate) {
      try {
        const p = await this.pricing.computeStayPricingSummary(booking.startDate, booking.endDate);
        lines.push("");
        lines.push("Estimation tarifaire hébergement (nuits, promos jour et promo séjour éventuelles):");
        lines.push(`  Nombre de nuits: ${p.nightsCount}`);
        lines.push(
          p.priceOnRequest || p.totalCents == null
            ? "  Total hébergement estimé: tarif sur demande"
            : `  Total hébergement estimé: ${(p.totalCents / 100).toFixed(2)} €`
        );
        if (p.stayPromo) {
          lines.push(
            `  Promo séjour: ${p.stayPromo.promoPercent}%${p.stayPromo.label ? ` — ${p.stayPromo.label}` : ""}`
          );
        }
      } catch {
        /* estimation indisponible */
      }
    }
    lines.push("");
    lines.push(`Identifiant réservation: ${booking.id}`);
    return lines.join("\n");
  }

  private async assertRangeAndAvailability(
    bookings: BookingRepository,
    start: Date,
    end: Date,
    excludeBookingId?: string
  ) {
    if (isNaN(start.getTime())) throw new AppError("INVALID_START", 400);
    if (isNaN(end.getTime())) throw new AppError("INVALID_END", 400);
    if (end <= start) throw new AppError("INVALID_RANGE", 400);

    const startKey = start.toISOString().slice(0, 10);
    const checkoutKey = end.toISOString().slice(0, 10);
    const startCfg = await bookings.findDayConfigByDate(new Date(`${startKey}T00:00:00.000Z`));
    if (startCfg && !startCfg.arrivalAllowed) throw new AppError("ARRIVAL_NOT_ALLOWED", 409);
    const checkoutCfg = await bookings.findDayConfigByDate(new Date(`${checkoutKey}T00:00:00.000Z`));
    if (checkoutCfg && !checkoutCfg.departureAllowed) throw new AppError("DEPARTURE_NOT_ALLOWED", 409);

    const overlap = await bookings.findOverlappingBooking(start, end, excludeBookingId);
    if (overlap) throw new AppError("DATES_UNAVAILABLE", 409);
    const blockOverlap = await bookings.findOverlappingBlock(start, end);
    if (blockOverlap) throw new AppError("DATES_UNAVAILABLE", 409);
  }

  /** Règles des demandes publiques et clients. L’admin garde les séjours passés. */
  private async assertGuestStayRules(start: Date, end: Date) {
    const settings = await this.bookings.findSettings();
    if (settings?.maintenanceMode) throw new AppError("MAINTENANCE_MODE", 409);
    if (utcYmd(start) < parisTodayYmd()) throw new AppError("PAST_DATES", 400);
    const minNights = settings?.minNights ?? 1;
    if (nightCount(start, end) < minNights) throw new AppError("MIN_NIGHTS", 409);
  }

  private async assertCapacity(guestCount: number | undefined, overflow: boolean | undefined) {
    const lodging = await this.bookings.findLodgingCapacity();
    const maxGuests = lodging?.maxGuests;
    if (maxGuests == null) return { guestCount: guestCount ?? null, capacityOverflowRequested: false };
    const count = guestCount ?? maxGuests;
    if (count > maxGuests && !overflow) throw new AppError("CAPACITY_EXCEEDED", 409);
    return { guestCount: count, capacityOverflowRequested: Boolean(overflow && count > maxGuests) };
  }

  private async assertNotBlocked(userId: string) {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { blockedAt: true } });
    if (user?.blockedAt) throw new AppError("ACCOUNT_BLOCKED", 403);
  }

  private async notifyLodgingOwners(establishmentId: string, subject: string, text: string, event: string) {
    const owners = await prisma.establishmentOwner.findMany({
      where: { establishmentId },
      include: { owner: true }
    });
    for (const link of owners) {
      const email = link.owner.email?.trim() ?? "";
      this.mail.notifyNotice({
        to: email,
        name: `${link.owner.firstName} ${link.owner.lastName}`.trim(),
        subject,
        text,
        event: `${event}:${link.ownerId}`
      });
    }
  }

  private requestDeadlinePassed(booking: { status: string; respondBy: Date | null }): boolean {
    return booking.status === "PENDING" && Boolean(booking.respondBy && booking.respondBy.getTime() <= Date.now());
  }

  private async expireIfDeadlinePassed(id: string, booking: { status: string; respondBy: Date | null }) {
    if (!this.requestDeadlinePassed(booking)) return false;
    const updated = await prisma.booking.updateMany({
      where: { id, status: "PENDING" },
      data: { status: "EXPIRED" }
    });
    if (updated.count === 0) return false;
    const row = await prisma.booking.findUnique({ where: { id }, include: { user: true } });
    if (row?.user?.email) {
      const locale = parseUiLocale(row.guestLocale === "en" || row.user.preferredLocale === "en" ? "en" : "fr");
      const copy = mailCopy(locale);
      this.mail.notifyNotice({ to: row.user.email, name: row.user.profileName, subject: copy.expiredSubject, text: copy.expiredText, locale, event: `expired:${id}` });
    }
    return true;
  }

  private assertOpenRequest(booking: { status: string; respondBy: Date | null }) {
    if (booking.status === "EXPIRED" || this.requestDeadlinePassed(booking)) {
      throw new AppError("BOOKING_EXPIRED", 409);
    }
    if (booking.status !== "PENDING") throw new AppError("NOT_A_REQUEST", 409);
  }

  private async stayPriceOnLodging(establishmentId: string, startDate: Date, endDate: Date): Promise<number | null> {
    try {
      const pricing = await runWithEstablishment(establishmentId, () =>
        this.pricing.computeStayPricingSummary(startDate, endDate)
      );
      return pricing.totalCents;
    } catch {
      return null;
    }
  }

  private async freezeContractTerms(bookingId: string) {
    const detail = await prisma.booking.findUnique({
      where: { id: bookingId },
      include: { establishment: { include: { settings: true } } }
    });
    if (!detail || detail.status !== "CONFIRMED") return;
    if (detail.agreedTermsFrozenAt) return;
    let cents: number | null;
    if (detail.priceProposalStatus === "ACCEPTED" && detail.proposedPriceCents != null) {
      cents = detail.proposedPriceCents;
    } else {
      cents = await this.stayPriceOnLodging(detail.establishmentId, detail.startDate, detail.endDate);
    }
    await prisma.booking.update({
      where: { id: bookingId },
      data: {
        agreedPriceCents: cents,
        agreedDepositCents: depositOf(detail, detail.establishment.depositCents),
        agreedDepositReturnDays: detail.priceProposalStatus === "ACCEPTED" ? detail.agreedDepositReturnDays : detail.establishment.depositReturnDays,
        agreedCancellationPolicy: detail.establishment.cancellationPolicy,
        agreedCheckInTime: detail.establishment.settings?.checkInTime ?? null,
        agreedCheckOutTime: detail.establishment.settings?.checkOutTime ?? null,
        agreedTermsFrozenAt: new Date()
      }
    });
  }

  private async generateContractPdf(bookingId: string) {
    const detail = await prisma.booking.findUnique({
      where: { id: bookingId },
      include: { user: true, establishment: { include: { settings: true, owners: { include: { owner: true } } } } }
    });
    if (!detail || detail.status !== "CONFIRMED") throw new AppError("NOT_FOUND", 404);
    const lodging = detail.establishment;
    const ownerName = lodging.owners
      .map((link) => `${link.owner.firstName} ${link.owner.lastName}`.trim())
      .filter(Boolean)
      .join(", ");
    const frozen = Boolean(detail.agreedTermsFrozenAt);
    return renderRentalContractPdf({
      lodgingName: lodging.name,
      lodgingAddress: lodging.settings?.address ?? "",
      ownerName,
      guestName: detail.user?.profileName ?? "",
      guestEmail: detail.user?.email ?? "",
      startDate: detail.startDate.toISOString().slice(0, 10),
      endDate: detail.endDate.toISOString().slice(0, 10),
      guestCount: detail.guestCount,
      agreedRentCents: detail.agreedPriceCents,
      depositCents: frozen ? detail.agreedDepositCents : lodging.depositCents,
      depositReturnDays: frozen ? detail.agreedDepositReturnDays : lodging.depositReturnDays,
      cancellationPolicy: frozen ? (detail.agreedCancellationPolicy ?? "") : lodging.cancellationPolicy,
      checkInTime: frozen ? detail.agreedCheckInTime : (lodging.settings?.checkInTime ?? null),
      checkOutTime: frozen ? detail.agreedCheckOutTime : (lodging.settings?.checkOutTime ?? null)
    });
  }

  private async afterConfirmed(bookingId: string) {
    await this.freezeContractTerms(bookingId);
    const detail = await this.bookings.findByIdWithUser(bookingId);
    if (!detail) return;
    if (detail.user?.id) {
      const user = await prisma.user.findUnique({ where: { id: detail.user.id } });
      if (user?.isGuest) {
        const { token } = await issueSetupLink(user.id, 72 * 60 * 60 * 1000, { extend: true });
        const locale = parseUiLocale(user.preferredLocale);
        const copy = mailCopy(locale);
        const url = `${getPrimaryAppOrigin()}/choisir-mot-de-passe?token=${token}`;
        this.mail.notifyNotice({
          to: user.email,
          name: user.profileName,
          subject: copy.confirmedSubject,
          text: copy.confirmedText(url),
          locale,
          event: `confirmed:${bookingId}`
        });
      }
    }
  }

  async createPublicRequest(body: PublicBookingRequestBody) {
    const locale = parseUiLocale(body.locale);
    const emailClean = normalizeEmail(body.email);
    const phoneClean = body.phone.trim();
    const start = new Date(body.startDate);
    const end = new Date(body.endDate);
    await requirePublicSeasonalLodging();
    await this.assertGuestStayRules(start, end);
    await this.assertRangeAndAvailability(this.bookings, start, end);

    const capacity = await this.assertCapacity(body.guestCount, body.capacityOverflowRequested);

    // Preuve de l’adresse avant toute lecture de compte : rien n’est révélé ni écrit sans elle.
    if (!body.verificationCode) {
      if (!this.mail.enabled) throw new AppError("MAIL_DISABLED", 503);
      // File pleine : le code précédent reste valable, aucun quota consommé.
      await assertMailQueueRoom("email-code", undefined, emailClean).catch(() => {
        throw new AppError("MAIL_SEND_FAILED", 502);
      });
      const { code, rollback } = await issueEmailCode(emailClean);
      const copy = mailCopy(locale);
      try {
        if (!(await this.mail.sendNotice({ to: emailClean, subject: copy.codeSubject, text: copy.codeText(code), locale }))) throw new Error("MAIL_NOT_SENT");
      } catch (e) {
        await rollback().catch(() => {});
        logMailFailure("email-code", e);
        throw new AppError("MAIL_SEND_FAILED", 502);
      }
      return { ok: true as const, verificationRequired: true as const };
    }
    const release = await consumeEmailCode(emailClean, body.verificationCode);

    // Ne jamais rattacher une demande anonyme à un compte réel (anti-takeover).
    // Match email uniquement ; pas de match téléphone → compte existant.
    const reserved = await (async () => {
    const existingByEmail = await this.bookings.findUserByEmailInsensitive(emailClean);
    let client = existingByEmail;

    if (client && !client.isGuest) {
      throw new AppError("ACCOUNT_EXISTS_LOGIN_REQUIRED", 409);
    }

    if (!client) {
      const passwordHash = await hashRandomGuestPassword();
      client = await this.bookings.createUser({
        email: emailClean,
        passwordHash,
        profileName: body.name.trim(),
        phone: phoneClean,
        isGuest: true,
        preferredLocale: locale
      });
    } else {
      await this.assertNotBlocked(client.id);
      // Compte ouvert par une inscription anonyme : les coordonnées prouvées le complètent.
      await prisma.user.updateMany({
        where: { id: client.id, selfRegistered: true, isGuest: true },
        data: { profileName: body.name.trim(), phone: phoneClean, selfRegistered: false }
      });
      await this.bookings.updateUser(client.id, { preferredLocale: locale });
    }
    await this.assertNotBlocked(client.id);

    const feeRows = await this.ancillaryFees.loadActiveOrdered();
    const { ancillaryTotalCents, ancillarySnapshot } = ancillarySnapshotFromFees(feeRows);

    const booking = await this.bookings.withLodgingLock(async (bookings) => {
      await this.assertRangeAndAvailability(bookings, start, end);
      return bookings.createBooking({
        userId: client.id,
        startDate: start,
        endDate: end,
        notes: body.notes,
        equipment: body.equipment,
        status: "PENDING",
        ancillaryTotalCents,
        ancillarySnapshot,
        guestCount: capacity.guestCount,
        capacityOverflowRequested: capacity.capacityOverflowRequested,
        respondBy: new Date(Date.now() + BOOKING_RESPONSE_MS),
        guestLocale: locale
      });
    });
    return { client, booking, feeRows, ancillaryTotalCents };
    })().catch(async (e) => {
      await release().catch(() => {});
      throw e;
    });
    const { client, booking, feeRows, ancillaryTotalCents } = reserved;

    const conv = await this.bookings.findOrCreateConversation(client.id);
    const bodyText = await this.buildBookingReservationChatBody({
      headline: "Nouvelle demande de réservation (sans compte)",
      booking: {
        id: booking.id,
        startDate: start,
        endDate: end,
        status: booking.status,
        notes: body.notes,
        equipment: body.equipment,
        ancillaryTotalCents
      },
      feeRows,
      guest: { name: body.name, email: emailClean, phone: phoneClean },
      includePricingEstimate: true
    });

    const chatMessage = await this.bookings.createMessage({
      conversationId: conv.id,
      senderId: client.id,
      body: bodyText,
      bookingId: booking.id
    });
    await this.bookings.touchConversation(conv.id);
    this.chatEmitter.emitNewMessage(conv.id, chatMessage);

    this.mail.notifyBookingCreated({
      bookingId: booking.id,
      startDate: start,
      endDate: end,
      status: booking.status,
      guestName: body.name,
      guestEmail: emailClean,
      guestPhone: phoneClean,
      notes: body.notes,
      equipment: body.equipment,
      ancillaryTotalCents,
      locale
    });
    await this.notifyLodgingOwners(
      currentEstablishmentId(),
      "Nouvelle demande de réservation",
      `Une demande de réservation a été envoyée pour votre logement. Vous avez 24 heures pour y répondre.`,
      `booking-created:${booking.id}`
    );

    return { ok: true as const, bookingId: booking.id, conversationId: conv.id };
  }

  async createAuthenticated(
    userId: string,
    role: AppRole,
    body: CreateBookingBody
  ) {
    const locale = parseUiLocale(body.locale);
    const start = new Date(body.startDate);
    const end = new Date(body.endDate);
    if (role === "CLIENT") {
      await requirePublicSeasonalLodging();
      await this.assertGuestStayRules(start, end);
      await this.assertNotBlocked(userId);
      await this.bookings.updateUser(userId, { preferredLocale: locale });
    }
    await this.assertRangeAndAvailability(this.bookings, start, end);
    const capacity = await this.assertCapacity(body.guestCount, body.capacityOverflowRequested);

    const feeRows = await this.ancillaryFees.loadActiveOrdered();
    const { ancillaryTotalCents, ancillarySnapshot } = ancillarySnapshotFromFees(feeRows);
    const booking = await this.bookings.withLodgingLock(async (bookings) => {
      await this.assertRangeAndAvailability(bookings, start, end);
      return bookings.createBooking({
        userId,
        startDate: start,
        endDate: end,
        notes: body.notes,
        equipment: body.equipment,
        status: "PENDING",
        ancillaryTotalCents,
        ancillarySnapshot,
        guestCount: capacity.guestCount,
        capacityOverflowRequested: capacity.capacityOverflowRequested,
        respondBy: new Date(Date.now() + BOOKING_RESPONSE_MS),
        guestLocale: locale
      });
    });

    if (role === "CLIENT") {
      const user = await this.bookings.findUserById(userId);
      if (user) {
        const conv = await this.bookings.findOrCreateConversation(user.id);
        const bodyText = await this.buildBookingReservationChatBody({
          headline: "Nouvelle demande de réservation (compte client)",
          booking: {
            id: booking.id,
            startDate: start,
            endDate: end,
            status: booking.status,
            notes: body.notes,
            equipment: body.equipment,
            ancillaryTotalCents
          },
          feeRows,
          guest: {
            name: user.profileName ?? undefined,
            email: user.email,
            phone: user.phone ?? undefined
          },
          includePricingEstimate: true
        });
        const chatMessage = await this.bookings.createMessage({
          conversationId: conv.id,
          senderId: user.id,
          body: bodyText,
          bookingId: booking.id
        });
        await this.bookings.touchConversation(conv.id);
        this.chatEmitter.emitNewMessage(conv.id, chatMessage);

        this.mail.notifyBookingCreated({
          bookingId: booking.id,
          startDate: start,
          endDate: end,
          status: booking.status,
          guestName: user.profileName,
          guestEmail: user.email,
          guestPhone: user.phone,
          notes: body.notes,
          equipment: body.equipment,
          ancillaryTotalCents,
          locale
        });
        await this.notifyLodgingOwners(
          currentEstablishmentId(),
          "Nouvelle demande de réservation",
          `Une demande de réservation a été envoyée pour votre logement. Vous avez 24 heures pour y répondre.`,
          `booking-created:${booking.id}`
        );
      }
    }

    return booking;
  }

  async listClients(role: AppRole) {
    const rows = await this.bookings.listClients();
    if (role !== "MANAGER") return rows;
    const hidden = await this.monthlyTenantKeys();
    return rows.filter(
      (row) => !hidden.ids.has(row.id) && !hidden.emails.has(row.email.trim().toLowerCase())
    );
  }

  private async monthlyTenantKeys() {
    const tenants = await prisma.monthlyTenant.findMany({
      where: { establishmentId: currentEstablishmentId() },
      select: { userId: true, email: true, name: true, firstName: true, lastName: true }
    });
    return {
      ids: new Set(tenants.map((tenant) => tenant.userId).filter((id): id is string => Boolean(id))),
      emails: new Set(
        tenants.map((tenant) => tenant.email?.trim().toLowerCase()).filter((email): email is string => Boolean(email))
      ),
      names: new Set(
        tenants
          .flatMap((tenant) => [tenant.name, `${tenant.firstName} ${tenant.lastName}`.trim()])
          .map((name) => name.trim().toLowerCase())
          .filter(Boolean)
      )
    };
  }

  private async redactMonthlyTenantsFromBookings<
    T extends { user: { email: string; profileName: string | null; phone: string | null } }
  >(rows: T[]): Promise<T[]> {
    const hidden = await this.monthlyTenantKeys();
    return rows.map((row) => {
      const email = row.user.email.trim().toLowerCase();
      const name = (row.user.profileName ?? "").trim().toLowerCase();
      if (!hidden.emails.has(email) && !hidden.names.has(name)) return row;
      return {
        ...row,
        user: { ...row.user, email: "", profileName: "", phone: null }
      };
    });
  }

  /** Réservation confirmée posée sur le logement ouvert, pour un client existant ou un nouveau client. */
  async createForClient(body: AdminCreateBookingBody, role: AppRole) {
    const start = new Date(`${body.startDate}T00:00:00.000Z`);
    const end = new Date(`${body.endDate}T00:00:00.000Z`);
    await this.assertRangeAndAvailability(this.bookings, start, end);

    const residenceProvided = body.residenceAddress !== undefined;
    const residenceAddress = body.residenceAddress?.trim() || null;
    // D3 (décision du 2 janvier 2027) : propriétaire et gestionnaire n’attachent
    // jamais un client directement. Invitation, acceptation explicite du
    // titulaire, réponse identique que le compte existe ou non. L’admin,
    // qui voit tout, garde la création directe.
    if (role !== "ADMIN") return this.createClientInvitation(body, residenceAddress);
    const resolved = body.clientId
      ? await this.applyClientProfile(body.clientId, {
          residenceAddress: residenceProvided ? residenceAddress : undefined,
          firstName: body.firstName,
          lastName: body.lastName
        })
      : await this.findOrCreateClient({ ...body.client!, residenceAddress });

    const feeRows = await this.ancillaryFees.loadActiveOrdered();
    const { ancillaryTotalCents, ancillarySnapshot } = ancillarySnapshotFromFees(feeRows);
    const booking = await this.bookings.withLodgingLock(async (bookings) => {
      await this.assertRangeAndAvailability(bookings, start, end);
      return bookings.createBooking({
        userId: resolved.user.id,
        startDate: start,
        endDate: end,
        notes: body.notes,
        platform: body.platform ?? null,
        status: "CONFIRMED",
        ancillaryTotalCents,
        ancillarySnapshot
      });
    });

    const conv = await this.bookings.findOrCreateConversation(resolved.user.id);
    const bodyText = await this.buildBookingReservationChatBody({
      headline: "Réservation ajoutée par le propriétaire",
      booking: {
        id: booking.id,
        startDate: start,
        endDate: end,
        status: booking.status,
        notes: body.notes,
        platform: booking.platform,
        ancillaryTotalCents
      },
      feeRows,
      guest: {
        name: resolved.user.profileName ?? undefined,
        firstName: resolved.user.firstName,
        lastName: resolved.user.lastName,
        email: resolved.user.email,
        phone: resolved.user.phone ?? undefined,
        residenceAddress: resolved.user.residenceAddress
      },
      includePricingEstimate: true
    });
    const chatMessage = await this.bookings.createMessage({
      conversationId: conv.id,
      senderId: resolved.user.id,
      body: bodyText,
      bookingId: booking.id
    });
    await this.bookings.touchConversation(conv.id);
    this.chatEmitter.emitNewMessage(conv.id, chatMessage);

    await prisma.booking.update({
      where: { id: booking.id },
      data: { everConfirmedAt: new Date() }
    });
    await this.afterConfirmed(booking.id);
    return { booking, clientCreated: resolved.created };
  }

  async updateForAdmin(id: string, body: AdminUpdateBookingBody, role: AppRole) {
    const existing = await this.bookings.findByIdWithUser(id);
    if (!existing) throw new AppError("NOT_FOUND", 404);
    if (existing.status === "EXPIRED" || existing.status === "CANCELLED") {
      throw new AppError("BOOKING_TRANSITION", 409);
    }
    if (await this.expireIfDeadlinePassed(id, existing)) throw new AppError("BOOKING_EXPIRED", 409);
    const start = new Date(`${body.startDate}T00:00:00.000Z`);
    const end = new Date(`${body.endDate}T00:00:00.000Z`);
    const datesChangedBeforeWrite =
      existing.startDate.getTime() !== start.getTime() || existing.endDate.getTime() !== end.getTime();
    if (existing.status === "PENDING" && existing.priceProposalStatus === "ACCEPTED" && datesChangedBeforeWrite) {
      throw new AppError("PRICE_ACCEPTED_LOCKED", 409, "Un prix accepté ne peut plus voir ses dates modifiées avant confirmation.");
    }
    if (
      existing.status === "CONFIRMED" &&
      datesChangedBeforeWrite &&
      nightCount(start, end) > nightCount(existing.startDate, existing.endDate) &&
      body.extensionPriceCents === undefined
    ) {
      throw new AppError(
        "EXTENSION_PRICE_REQUIRED",
        400,
        "Le prix des nuits ajoutées doit être convenu entre les parties."
      );
    }
    const extending =
      existing.status === "CONFIRMED" &&
      datesChangedBeforeWrite &&
      nightCount(start, end) > nightCount(existing.startDate, existing.endDate);
    const reachesFuture = datesChangedBeforeWrite && end.getTime() > Date.now();
    if (reachesFuture) await this.bookings.assertNotArchived();
    if (existing.status === "CONFIRMED") {
      await this.freezeContractTerms(id);
    }
    // R9/T5 : une prolongation est une proposition. Dates et prix ne bougent
    // qu'après acceptation explicite du locataire (jeton de décision).
    if (extending) {
      await this.assertRangeAndAvailability(this.bookings, start, end, id);
      const token = makeSetupToken();
      await prisma.booking.update({
        where: { id },
        data: {
          extensionStartDate: start,
          extensionEndDate: end,
          extensionPriceCents: body.extensionPriceCents,
          extensionStatus: "PENDING",
          extensionTokenHash: token.hash,
          extensionExpiresAt: new Date(Date.now() + 72 * 60 * 60 * 1000),
          notes: body.notes?.trim() || existing.notes
        }
      });
      const email = existing.user?.email?.trim();
      if (email) {
        const url = `${getPrimaryAppOrigin()}/decision-prolongation?booking=${encodeURIComponent(id)}&token=${encodeURIComponent(token.token)}`;
        this.mail.notifyNotice({
          to: email,
          name: existing.user?.profileName,
          subject: "Proposition de prolongation de votre séjour",
          text:
            `Le propriétaire vous propose de prolonger votre séjour jusqu’au ${body.endDate} ` +
            `pour ${((body.extensionPriceCents ?? 0) / 100).toFixed(2)} €. ` +
            `Vous pouvez accepter ou refuser ici : ${url} ` +
            `Sans votre acceptation, vos dates et le prix convenu restent inchangés.`,
          locale: parseUiLocale(existing.guestLocale),
          event: `extension:${token.hash}`
        });
      }
      return { ok: true as const, extensionProposalStatus: "PENDING" as const };
    }
    await this.assertRangeAndAvailability(this.bookings, start, end, id);
    // D3 : le profil global d’un client n’est modifiable que par l’admin.
    if (existing.user && role === "ADMIN") {
      await this.applyClientProfile(existing.user.id, {
        residenceAddress: body.residenceAddress !== undefined ? body.residenceAddress.trim() || null : undefined,
        firstName: body.firstName,
        lastName: body.lastName
      });
      if (body.phone !== undefined) {
        await this.bookings.updateUser(existing.user.id, { phone: body.phone.trim() || null });
      }
    }
    const platform = body.platform === undefined ? existing.platform : body.platform;
    await this.bookings.withLodgingLock(async (bookings) => {
      if (reachesFuture) await bookings.assertNotArchived();
      await this.assertRangeAndAvailability(bookings, start, end, id);
      await bookings.updateBooking(id, {
        startDate: start,
        endDate: end,
        notes: body.notes?.trim() || null,
        platform,
        clearPlatformImage: !platform
      });
    });
    return { ok: true as const };
  }


  /** Invitation client (D3) : aucun compte lu, aucune réservation créée. */
  private async createClientInvitation(body: AdminCreateBookingBody, residenceAddress: string | null) {
    const start = new Date(`${body.startDate}T00:00:00.000Z`);
    const end = new Date(`${body.endDate}T00:00:00.000Z`);
    await this.bookings.assertNotArchived();
    await this.assertRangeAndAvailability(this.bookings, start, end);
    let client = body.client;
    if (body.clientId) {
      const scoped = await this.listClients("OWNER");
      const found = scoped.find((c) => c.id === body.clientId);
      if (!found) throw new AppError("CLIENT_NOT_FOUND", 404);
      client = {
        firstName: found.firstName?.trim() || found.profileName?.trim() || "Client",
        lastName: found.lastName?.trim() || "",
        email: found.email,
        phone: found.phone?.trim() || "000000"
      };
    }
    const email = normalizeEmail(client!.email);
    const mailboxKey = keyedHash("client-invitation", canonicalMailbox(email));
    const token = makeSetupToken();
    const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000);
    const invitation = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${mailboxKey}))`;
      const sentLastHour = await tx.clientInvitation.count({
        where: { mailboxKey, mailSentAt: { gte: new Date(Date.now() - 60 * 60 * 1000) } }
      });
      return tx.clientInvitation.create({
        data: {
          establishmentId: currentEstablishmentId(),
          email,
          mailboxKey,
          firstName: client!.firstName.trim(),
          lastName: client!.lastName.trim(),
          phone: client!.phone.trim(),
          residenceAddress,
          startDate: start,
          endDate: end,
          notes: body.notes,
          platform: body.platform ?? null,
          tokenHash: token.hash,
          expiresAt,
          mailSentAt: sentLastHour < 3 ? new Date() : null
        }
      });
    });
    if (invitation.mailSentAt) {
      const url = `${getPrimaryAppOrigin()}/invitation-client?invitation=${encodeURIComponent(invitation.id)}&token=${encodeURIComponent(token.token)}`;
      this.mail.notifyNotice({
        to: email,
        subject: "Invitation à confirmer votre réservation / Invitation to confirm your booking",
        text:
          `Bonjour,\n\nUn propriétaire vous invite à confirmer une réservation du ${body.startDate} au ${body.endDate}. ` +
          `Rien n’est réservé et aucun compte n’est créé sans votre acceptation explicite. ` +
          `Vous pouvez accepter ou refuser ici : ${url}\n` +
          `Ce lien expire dans 72 heures. Les dates ne sont pas bloquées pendant l’attente.\n\n` +
          `Hello,\n\nAn owner invites you to confirm a booking from ${body.startDate} to ${body.endDate}. ` +
          `Nothing is booked and no account is created without your explicit acceptance. ` +
          `You can accept or decline here: ${url}\nThis link expires in 72 hours. Dates are not held while you decide.`,
        event: `client-invitation:${invitation.id}`
      });
    }
    return {
      ok: true as const,
      booking: null,
      clientCreated: false as const,
      invitation: {
        id: invitation.id,
        status: "PENDING_ACCEPTANCE" as const,
        startDate: body.startDate,
        endDate: body.endDate,
        expiresAt: expiresAt.toISOString()
      }
    };
  }

  async listClientInvitations() {
    const now = new Date();
    await prisma.clientInvitation.updateMany({
      where: { establishmentId: currentEstablishmentId(), status: "PENDING_ACCEPTANCE", expiresAt: { lte: now } },
      data: { status: "EXPIRED", tokenHash: null, decidedAt: now }
    });
    const rows = await prisma.clientInvitation.findMany({
      where: { establishmentId: currentEstablishmentId() },
      orderBy: { createdAt: "desc" },
      take: 100,
      select: { id: true, status: true, email: true, firstName: true, lastName: true, startDate: true, endDate: true, expiresAt: true, createdAt: true, bookingId: true }
    });
    return rows.map((r) => ({ ...r, startDate: utcYmd(r.startDate), endDate: utcYmd(r.endDate) }));
  }

  private async loadInvitation(id: string, token: string) {
    const inv = await prisma.clientInvitation.findUnique({ where: { id }, include: { establishment: { select: { name: true } } } });
    if (!inv || !inv.tokenHash || inv.tokenHash !== hashSetupToken(token)) throw new AppError("FORBIDDEN", 403);
    if (inv.status === "PENDING_ACCEPTANCE" && inv.expiresAt.getTime() <= Date.now()) {
      await prisma.clientInvitation.updateMany({
        where: { id, status: "PENDING_ACCEPTANCE" },
        data: { status: "EXPIRED", tokenHash: null, decidedAt: new Date() }
      });
      throw new AppError("INVITATION_EXPIRED", 410);
    }
    if (inv.status !== "PENDING_ACCEPTANCE") throw new AppError("FORBIDDEN", 403);
    return inv;
  }

  async clientInvitationDetails(id: string, token: string) {
    const inv = await this.loadInvitation(id, token);
    return {
      status: inv.status,
      lodgingName: inv.establishment.name,
      startDate: utcYmd(inv.startDate),
      endDate: utcYmd(inv.endDate),
      notes: inv.notes,
      platform: inv.platform,
      firstName: inv.firstName,
      lastName: inv.lastName,
      phone: inv.phone,
      expiresAt: inv.expiresAt.toISOString()
    };
  }

  async decideClientInvitation(id: string, token: string, accept: boolean, confirmed?: { firstName?: string; lastName?: string; phone?: string }) {
    const inv = await this.loadInvitation(id, token);
    if (!accept) {
      const done = await prisma.clientInvitation.updateMany({
        where: { id, status: "PENDING_ACCEPTANCE", tokenHash: hashSetupToken(token) },
        data: { status: "REFUSED", tokenHash: null, decidedAt: new Date() }
      });
      if (!done.count) throw new AppError("FORBIDDEN", 403);
      return { ok: true as const, status: "REFUSED" as const };
    }
    return runWithEstablishment(inv.establishmentId, async () => {
      await this.bookings.assertNotArchived();
      // Réclamation atomique du jeton : usage unique, même en concurrence.
      const claimed = await prisma.clientInvitation.updateMany({
        where: { id, status: "PENDING_ACCEPTANCE", tokenHash: hashSetupToken(token), expiresAt: { gt: new Date() } },
        data: { status: "ACCEPTED", tokenHash: null, decidedAt: new Date() }
      });
      if (!claimed.count) throw new AppError("FORBIDDEN", 403);
      try {
        // Disponibilité d’abord : si les dates sont prises, aucun compte n’est créé.
        await this.assertRangeAndAvailability(this.bookings, inv.startDate, inv.endDate);
        const existing = await this.bookings.findUserByEmailInsensitive(inv.email);
        if (existing && (existing.role !== "CLIENT" || existing.blockedAt)) {
          throw new AppError("INVITATION_UNAVAILABLE", 409);
        }
        let user = existing;
        if (!user) {
          const firstName = confirmed?.firstName?.trim() || inv.firstName;
          const lastName = confirmed?.lastName?.trim() || inv.lastName;
          user = await this.bookings.createUser({
            email: inv.email,
            passwordHash: await hashRandomGuestPassword(),
            profileName: [firstName, lastName].filter(Boolean).join(" "),
            firstName,
            lastName,
            phone: confirmed?.phone?.trim() || inv.phone,
            isGuest: true,
            residenceAddress: inv.residenceAddress
          });
        } else if (user.selfRegistered && user.isGuest && (confirmed?.firstName || confirmed?.lastName || confirmed?.phone)) {
          // Coordonnées confirmées par le titulaire lui-même, jamais par un tiers.
          const firstName = confirmed.firstName?.trim() || user.firstName || inv.firstName;
          const lastName = confirmed.lastName?.trim() || user.lastName || inv.lastName;
          user = await this.bookings.updateUser(user.id, {
            firstName, lastName,
            profileName: [firstName, lastName].filter(Boolean).join(" "),
            phone: confirmed.phone?.trim() || user.phone,
            selfRegistered: false
          });
        }
        const feeRows = await this.ancillaryFees.loadActiveOrdered();
        const { ancillaryTotalCents, ancillarySnapshot } = ancillarySnapshotFromFees(feeRows);
        const booking = await this.bookings.withLodgingLock(async (bookings) => {
          await bookings.assertNotArchived();
          await this.assertRangeAndAvailability(bookings, inv.startDate, inv.endDate);
          return bookings.createBooking({
            userId: user!.id,
            startDate: inv.startDate,
            endDate: inv.endDate,
            notes: inv.notes ?? undefined,
            platform: inv.platform,
            status: "CONFIRMED",
            ancillaryTotalCents,
            ancillarySnapshot
          });
        });
        await prisma.booking.update({ where: { id: booking.id }, data: { everConfirmedAt: new Date() } });
        await prisma.clientInvitation.update({ where: { id }, data: { bookingId: booking.id } });
        const conv = await this.bookings.findOrCreateConversation(user.id);
        const bodyText = await this.buildBookingReservationChatBody({
          headline: "Réservation confirmée après acceptation de l’invitation",
          booking: { id: booking.id, startDate: inv.startDate, endDate: inv.endDate, status: booking.status, notes: inv.notes, platform: inv.platform, ancillaryTotalCents },
          feeRows,
          includePricingEstimate: true
        });
        const chatMessage = await this.bookings.createMessage({ conversationId: conv.id, senderId: user.id, body: bodyText, bookingId: booking.id });
        await this.bookings.touchConversation(conv.id);
        this.chatEmitter.emitNewMessage(conv.id, chatMessage);
        await this.afterConfirmed(booking.id);
        return { ok: true as const, status: "ACCEPTED" as const, bookingId: booking.id };
      } catch (e) {
        // Dates prises entre-temps ou compte inutilisable : l’invitation
        // redevient en attente avec le même jeton, aucun rattachement partiel
        // de réservation. Un compte invité créé sans réservation reste un
        // simple compte invité, sans donnée d’un tiers.
        await prisma.clientInvitation.updateMany({
          where: { id, status: "ACCEPTED", bookingId: null },
          data: { status: "PENDING_ACCEPTANCE", tokenHash: hashSetupToken(token), decidedAt: null }
        }).catch(() => {});
        throw e;
      }
    });
  }

  private async requireClient(clientId: string) {
    const user = await this.bookings.findUserById(clientId);
    if (!user || user.role !== "CLIENT") throw new AppError("CLIENT_NOT_FOUND", 404);
    return user;
  }

  /** Champs absents : on ne touche pas à la fiche. `residenceAddress` à `null` efface l’adresse. */
  private async applyClientProfile(
    clientId: string,
    patch: { residenceAddress?: string | null; firstName?: string; lastName?: string }
  ) {
    const current = await this.requireClient(clientId);
    const data: Record<string, unknown> = {};
    if (patch.residenceAddress !== undefined) data.residenceAddress = patch.residenceAddress;
    const firstName = patch.firstName?.trim() ?? "";
    const lastName = patch.lastName?.trim() ?? "";
    if ((patch.firstName !== undefined || patch.lastName !== undefined) && (firstName || lastName)) {
      data.firstName = firstName || null;
      data.lastName = lastName || null;
      data.profileName = [firstName, lastName].filter(Boolean).join(" ");
    }
    if (!Object.keys(data).length) return { user: current, created: false as const };
    const user = await this.bookings.updateUser(current.id, data);
    return { user, created: false as const };
  }

  private async findOrCreateClient(input: {
    firstName: string;
    lastName: string;
    email: string;
    phone: string;
    residenceAddress: string | null;
  }) {
    const email = normalizeEmail(input.email);
    const firstName = input.firstName.trim();
    const lastName = input.lastName.trim();
    const profileName = [firstName, lastName].filter(Boolean).join(" ");
    const existing = await this.bookings.findUserByEmailInsensitive(email);
    if (existing?.selfRegistered && existing.isGuest && !existing.blockedAt) {
      const taken = await prisma.user.updateMany({
        where: { id: existing.id, selfRegistered: true, isGuest: true },
        data: { profileName, firstName, lastName, phone: input.phone.trim(), residenceAddress: input.residenceAddress, selfRegistered: false }
      });
      if (taken.count === 0) throw new AppError("CLIENT_UNAVAILABLE", 409, "Impossible d’enregistrer ce client. Contactez l’administrateur.");
      return { user: await this.requireClient(existing.id), created: true as const };
    }
    if (existing) {
      if (existing.role !== "CLIENT") throw new AppError("EMAIL_TAKEN", 409);
      const data: Record<string, unknown> = {};
      if (profileName) {
        data.firstName = firstName || null;
        data.lastName = lastName || null;
        data.profileName = profileName;
      }
      if (input.residenceAddress) data.residenceAddress = input.residenceAddress;
      if (!Object.keys(data).length) return { user: existing, created: false as const };
      const user = await this.bookings.updateUser(existing.id, data);
      return { user, created: false as const };
    }
    const passwordHash = await hashRandomGuestPassword();
    const user = await this.bookings.createUser({
      email,
      passwordHash,
      profileName,
      firstName,
      lastName,
      phone: input.phone.trim(),
      isGuest: true,
      residenceAddress: input.residenceAddress
    });
    return { user, created: true as const };
  }

  async listMine(userId: string, page: Page = DEFAULT_PAGE) {
    const rows = await this.bookings.findByUser(userId, page);
    return rows.map(({ establishment, ...row }) => ({ ...row, lodgingName: establishment.name, depositCents: depositOf(row, establishment.depositCents) }));
  }

  async adminList(role: AppRole, page: Page = DEFAULT_PAGE, range?: DateRange, filter: BookingFilter = { terms: [] }) {
    // La recherche ne doit pas révéler l’identité d’un locataire masqué au gestionnaire.
    const hidden = role === "MANAGER" && filter.terms.length ? await this.monthlyTenantKeys() : undefined;
    const rows = await this.bookings.findAllWithUser(page, range, filter, hidden);
    if (role !== "MANAGER") return rows;
    return this.redactMonthlyTenantsFromBookings(rows);
  }

  async remove(id: string) {
    const existing = await this.bookings.findByIdWithUser(id);
    if (!existing) throw new AppError("NOT_FOUND", 404);
    if (existing.status === "PENDING") {
      await prisma.booking.update({ where: { id }, data: { status: "CANCELLED" } });
      if (existing.user?.email) {
        this.mail.notifyNotice({
          to: existing.user.email,
          name: existing.user.profileName,
          subject: "Votre demande de réservation a été refusée",
          text: "Le logement a refusé votre demande de réservation. Elle n’est plus en attente.",
          event: `refused:${id}`
        });
      }
      throw new AppError(
        "BOOKING_PENDING_DELETE",
        409,
        "Une demande en attente ne se supprime pas. Elle a été refusée et le locataire est prévenu."
      );
    }
    if (existing.status === "CONFIRMED" || existing.everConfirmedAt || existing.agreedTermsFrozenAt) {
      throw new AppError(
        "BOOKING_CONFIRMED_DELETE",
        409,
        "Une réservation confirmée, même annulée ensuite, ne s’efface pas : la trace est conservée."
      );
    }
    await this.bookings.deleteBooking(id);
    return { ok: true as const };
  }

  async savePlatformImage(id: string, bytes: Buffer, contentType: string) {
    const allowed = new Set(["image/jpeg", "image/png", "image/webp"]);
    if (!allowed.has(contentType)) throw new AppError("IMAGE_TYPE", 400);
    if (bytes.length === 0 || bytes.length > 8_000_000) throw new AppError("IMAGE_TOO_LARGE", 400);
    const real = await checkImage(bytes, "IMAGE_TYPE");
    if (!allowed.has(real)) throw new AppError("IMAGE_TYPE", 400);
    await this.bookings.savePlatformImage(id, Uint8Array.from(bytes), real);
    return { ok: true as const };
  }

  async readPlatformImage(id: string) {
    const row = await this.bookings.findPlatformImage(id);
    if (!row?.platformImage || row.platformImage.byteLength === 0) throw new AppError("NOT_FOUND", 404);
    return { type: row.platformImageType || "application/octet-stream", body: Buffer.from(row.platformImage) };
  }

  async setStatus(id: string, body: SetBookingStatusBody) {
    const updated = await this.bookings.withLodgingLock(async (bookings) => {
      const existing = await bookings.findByIdWithUser(id);
      if (!existing) throw new AppError("NOT_FOUND", 404);
      if (existing.status === "EXPIRED") throw new AppError("BOOKING_EXPIRED", 409);
      if (this.requestDeadlinePassed(existing)) {
        await this.expireIfDeadlinePassed(id, existing);
        throw new AppError("BOOKING_EXPIRED", 409);
      }
      const allowed =
        (existing.status === "PENDING" && (body.status === "CONFIRMED" || body.status === "CANCELLED")) ||
        (existing.status === "CONFIRMED" && body.status === "CANCELLED");
      if (!allowed) throw new AppError("BOOKING_TRANSITION", 409);
      if (body.status === "CONFIRMED") {
        await bookings.assertNotArchived();
        await this.assertRangeAndAvailability(bookings, existing.startDate, existing.endDate, id);
        if (
          existing.guestCount &&
          existing.guestCount > ((await bookings.findLodgingCapacity())?.maxGuests ?? Infinity) &&
          !existing.capacityOverflowRequested
        ) {
          throw new AppError("CAPACITY_EXCEEDED", 409);
        }
      }
      return bookings.updateStatus(id, body.status);
    });
    if (body.status === "CONFIRMED") {
      await prisma.booking.updateMany({
        where: { id, everConfirmedAt: null },
        data: { everConfirmedAt: new Date() }
      });
      await this.afterConfirmed(id);
    }
    const detail = await this.bookings.findByIdWithUser(id);
    if (detail?.user?.email) {
      this.mail.notifyBookingStatusChanged({
        bookingId: detail.id,
        startDate: detail.startDate,
        endDate: detail.endDate,
        status: detail.status,
        guestName: detail.user.profileName,
        guestEmail: detail.user.email,
        guestPhone: detail.user.phone,
        notes: detail.notes,
        equipment: detail.equipment,
        ancillaryTotalCents: detail.ancillaryTotalCents,
        locale: parseUiLocale(detail.guestLocale)
      });
    }
    return updated;
  }

  async sendEmail(id: string, role?: AppRole) {
    const detail = await this.bookings.findByIdWithUser(id);
    if (!detail) throw new AppError("NOT_FOUND", 404);
    const email = detail.user?.email?.trim();
    if (!email) throw new AppError("NO_GUEST_EMAIL", 400);
    if (role === "MANAGER") {
      const hidden = await this.monthlyTenantKeys();
      if (hidden.emails.has(email.toLowerCase()) || (detail.user && hidden.ids.has(detail.user.id))) {
        throw new AppError("FORBIDDEN", 403);
      }
    }
    const owners = await this.bookings.listOwnerContacts();
    const copies = quittanceOwnerCopies(
      owners.map((link) => link.owner),
      email,
      ""
    );
    await alertUnreachableOwners("booking-notice", owners.map((link) => link.owner), "Copie du récapitulatif de réservation", `booking-notice:${id}`);
    try {
      await this.mail.sendBookingEmailToGuest({
        bookingId: detail.id,
        startDate: detail.startDate,
        endDate: detail.endDate,
        status: detail.status,
        guestName: detail.user.profileName,
        guestEmail: email,
        guestPhone: detail.user.phone,
        notes: detail.notes,
        equipment: detail.equipment,
        ancillaryTotalCents: detail.ancillaryTotalCents,
        copies,
        locale: parseUiLocale(detail.guestLocale)
      });
    } catch (e: unknown) {
      const name = e && typeof e === "object" && "name" in e ? String((e as { name: unknown }).name) : "";
      const message = e instanceof Error ? e.message : "";
      if (name === "MAIL_DISABLED" || message === "MAIL_DISABLED") {
        throw new AppError("MAIL_DISABLED", 503);
      }
      logMailFailure("booking-notice", e);
      throw new AppError("MAIL_SEND_FAILED", 502);
    }
    if (role === "MANAGER") return { ok: true as const };
    return { ok: true as const, to: email, owners: copies.map((copy) => copy.email) };
  }

  async propose(id: string, body: ProposeBookingBody, role?: AppRole) {
    const detail = await this.bookings.findByIdWithUser(id);
    if (!detail) throw new AppError("NOT_FOUND", 404);
    if (await this.expireIfDeadlinePassed(id, detail)) throw new AppError("BOOKING_EXPIRED", 409);
    this.assertOpenRequest(detail);
    if (detail.priceProposalStatus === "ACCEPTED") {
      throw new AppError("PRICE_ACCEPTED_LOCKED", 409, "Un prix accepté ne peut plus être modifié avant confirmation.");
    }
    const email = detail.user?.email?.trim();
    if (!email) throw new AppError("NO_GUEST_EMAIL", 400);

    const proposedStart = new Date(`${body.proposedStart}T00:00:00.000Z`);
    const proposedEnd = new Date(`${body.proposedEnd}T00:00:00.000Z`);
    if (!Number.isFinite(proposedStart.getTime()) || !Number.isFinite(proposedEnd.getTime()) || proposedEnd <= proposedStart) {
      throw new AppError("INVALID_PROPOSAL_DATES", 400);
    }

    try {
      await this.mail.sendCounterProposal({
        bookingId: detail.id,
        startDate: detail.startDate,
        endDate: detail.endDate,
        status: detail.status,
        guestName: detail.user?.profileName,
        guestEmail: email,
        guestPhone: detail.user?.phone,
        notes: detail.notes,
        equipment: detail.equipment,
        ancillaryTotalCents: detail.ancillaryTotalCents,
        locale: parseUiLocale(detail.guestLocale),
        proposedStart,
        proposedEnd,
        message: body.message.trim(),
        event: replayKey("proposal", id, [body.proposedStart, body.proposedEnd, body.message.trim()])
      });
    } catch (e: unknown) {
      const name = e instanceof Error ? e.message : "";
      if (name === "MAIL_DISABLED") throw new AppError("MAIL_DISABLED", 503);
      logMailFailure("counter-proposal", e);
      throw new AppError("MAIL_SEND_FAILED", 502);
    }
    if (role === "MANAGER") return { ok: true as const };
    return { ok: true as const, to: email };
  }

  async proposePrice(id: string, body: PriceProposalBody) {
    const detail = await this.bookings.findByIdWithUser(id);
    if (!detail) throw new AppError("NOT_FOUND", 404);
    if (await this.expireIfDeadlinePassed(id, detail)) throw new AppError("BOOKING_EXPIRED", 409);
    this.assertOpenRequest(detail);
    if (detail.priceProposalStatus === "ACCEPTED") {
      throw new AppError("PRICE_ACCEPTED_LOCKED", 409, "Un prix accepté ne peut plus être re-proposé avant confirmation.");
    }
    const token = makeSetupToken();
    await prisma.booking.update({
      where: { id },
      data: {
        proposedPriceCents: body.proposedPriceCents,
        priceProposalStatus: "PENDING",
        priceDecisionTokenHash: token.hash
      }
    });
    const email = detail.user?.email?.trim();
    if (email) {
      const locale = parseUiLocale(detail.guestLocale);
      const copy = mailCopy(locale);
      const url = `${getPrimaryAppOrigin()}/decision-prix?booking=${encodeURIComponent(id)}&token=${encodeURIComponent(token.token)}`;
      this.mail.notifyNotice({
        to: email,
        name: detail.user?.profileName,
        subject: copy.priceSubject,
        text: copy.priceText((body.proposedPriceCents / 100).toFixed(2), body.message.trim(), url),
        locale,
        event: `price:${token.hash}`
      });
    }
    return { ok: true as const };
  }

  private async applyPriceDecision(id: string, accept: boolean, expected?: ExpectedProposal) {
    const detail = await prisma.booking.findUnique({ where: { id }, include: { establishment: { select: { depositCents: true, depositReturnDays: true } } } });
    if (!detail) throw new AppError("NOT_FOUND", 404);
    if (await this.expireIfDeadlinePassed(id, detail)) throw new AppError("BOOKING_EXPIRED", 409);
    this.assertOpenRequest(detail);
    if (detail.priceProposalStatus !== "PENDING") throw new AppError("NO_PRICE_PROPOSAL", 409);
    const { depositCents, depositReturnDays } = detail.establishment;
    assertExpected(expected, detail.proposedPriceCents, detail.startDate, detail.endDate, { depositCents, ancillaryTotalCents: detail.ancillaryTotalCents });
    const done = await prisma.booking.updateMany({
      where: {
        id, status: "PENDING", priceProposalStatus: "PENDING", proposedPriceCents: detail.proposedPriceCents, startDate: detail.startDate, endDate: detail.endDate,
        ancillaryTotalCents: detail.ancillaryTotalCents, establishment: { depositCents, depositReturnDays }
      },
      data: {
        priceProposalStatus: accept ? "ACCEPTED" : "REFUSED",
        priceDecisionTokenHash: null,
        ...(accept ? { agreedDepositCents: depositCents, agreedDepositReturnDays: depositReturnDays } : {})
      }
    });
    if (!done.count) throw new AppError("PROPOSAL_CHANGED", 409);
    return { ok: true as const, priceProposalStatus: accept ? ("ACCEPTED" as const) : ("REFUSED" as const) };
  }

  async decidePrice(userId: string, id: string, body: PriceProposalDecision) {
    const detail = await prisma.booking.findFirst({ where: { id, userId } });
    if (!detail) throw new AppError("NOT_FOUND", 404);
    return this.applyPriceDecision(id, body.accept, body.expected);
  }

  async decidePriceWithToken(id: string, token: string, accept: boolean, expected?: ExpectedProposal) {
    const detail = await prisma.booking.findUnique({ where: { id } });
    if (!detail?.priceDecisionTokenHash) throw new AppError("NOT_FOUND", 404);
    if (detail.priceDecisionTokenHash !== hashSetupToken(token)) throw new AppError("FORBIDDEN", 403);
    return this.applyPriceDecision(id, accept, expected);
  }

  private async applyExtensionDecision(id: string, accept: boolean, expected?: ExpectedProposal) {
    const withDeposit = { establishment: { select: { depositCents: true } } };
    const detail = await prisma.booking.findUnique({ where: { id }, include: withDeposit });
    if (!detail) throw new AppError("NOT_FOUND", 404);
    if (detail.status !== "CONFIRMED" || detail.extensionStatus !== "PENDING") {
      throw new AppError("NO_EXTENSION_PROPOSAL", 409);
    }
    if (detail.extensionExpiresAt && detail.extensionExpiresAt.getTime() <= Date.now()) {
      await prisma.booking.update({
        where: { id },
        data: { extensionStatus: "REFUSED", extensionTokenHash: null }
      });
      throw new AppError("EXTENSION_EXPIRED", 409);
    }
    const terms = (b: typeof detail) => ({ depositCents: depositOf(b, b.establishment.depositCents), ancillaryTotalCents: b.ancillaryTotalCents });
    assertExpected(expected, detail.extensionPriceCents, detail.extensionStartDate, detail.extensionEndDate, terms(detail));
    if (!accept) {
      await prisma.booking.update({
        where: { id },
        data: {
          extensionStatus: "REFUSED",
          extensionTokenHash: null,
          extensionStartDate: null,
          extensionEndDate: null,
          extensionPriceCents: null,
          extensionExpiresAt: null
        }
      });
      return { ok: true as const, extensionProposalStatus: "REFUSED" as const };
    }
    const start = detail.extensionStartDate ?? detail.startDate;
    const end = detail.extensionEndDate ?? detail.endDate;
    await runWithEstablishment(detail.establishmentId, async () => {
      await this.bookings.withLodgingLock(async (bookings) => {
        // Une prolongation en attente n’empêche pas l’archivage : son acceptation est refusée ensuite.
        await bookings.assertNotArchived();
        await this.assertRangeAndAvailability(bookings, start, end, id);
        const current = await prisma.booking.findUniqueOrThrow({ where: { id }, include: withDeposit });
        if (current.extensionStatus !== "PENDING") throw new AppError("NO_EXTENSION_PROPOSAL", 409);
        assertExpected({ ...expected!, priceCents: detail.extensionPriceCents, startDate: utcYmd(start), endDate: utcYmd(end) }, current.extensionPriceCents, current.extensionStartDate ?? current.startDate, current.extensionEndDate ?? current.endDate, terms(current));
        await prisma.booking.update({
          where: { id },
          data: {
            startDate: start,
            endDate: end,
            agreedPriceCents:
              current.agreedPriceCents == null || current.extensionPriceCents == null
                ? current.agreedPriceCents
                : current.agreedPriceCents + current.extensionPriceCents,
            extensionStatus: "ACCEPTED",
            extensionTokenHash: null,
            extensionStartDate: null,
            extensionEndDate: null,
            extensionPriceCents: null,
            extensionExpiresAt: null
          }
        });
      });
    });
    return { ok: true as const, extensionProposalStatus: "ACCEPTED" as const };
  }

  async decideExtension(userId: string, id: string, body: PriceProposalDecision) {
    const detail = await prisma.booking.findFirst({ where: { id, userId } });
    if (!detail) throw new AppError("NOT_FOUND", 404);
    return this.applyExtensionDecision(id, body.accept, body.expected);
  }

  async decideExtensionWithToken(id: string, token: string, accept: boolean, expected?: ExpectedProposal) {
    const detail = await prisma.booking.findUnique({ where: { id } });
    if (!detail?.extensionTokenHash) throw new AppError("NOT_FOUND", 404);
    if (detail.extensionTokenHash !== hashSetupToken(token)) throw new AppError("FORBIDDEN", 403);
    return this.applyExtensionDecision(id, accept, expected);
  }

  /** T5/R9 : ce que le locataire s’apprête à accepter, sans coordonnées ni adresse. */
  async decisionDetails(id: string, token: string, kind: "price" | "extension") {
    const b = await prisma.booking.findUnique({ where: { id }, include: { establishment: { select: { name: true, depositCents: true } } } });
    const hash = kind === "price" ? b?.priceDecisionTokenHash : b?.extensionTokenHash;
    if (!b || !hash) throw new AppError("NOT_FOUND", 404);
    if (hash !== hashSetupToken(token)) throw new AppError("FORBIDDEN", 403);
    const common = {
      lodgingName: b.establishment.name,
      startDate: utcYmd(b.startDate),
      endDate: utcYmd(b.endDate),
      ancillaryTotalCents: b.ancillaryTotalCents,
      depositCents: depositOf(b, b.establishment.depositCents)
    };
    if (kind === "price") {
      this.assertOpenRequest(b);
      if (b.priceProposalStatus !== "PENDING") throw new AppError("NO_PRICE_PROPOSAL", 409);
      return {
        ...common,
        proposedPriceCents: b.proposedPriceCents,
        initialPriceCents: await this.stayPriceOnLodging(b.establishmentId, b.startDate, b.endDate),
        expiresAt: b.respondBy
      };
    }
    if (b.status !== "CONFIRMED" || b.extensionStatus !== "PENDING") throw new AppError("NO_EXTENSION_PROPOSAL", 409);
    if (b.extensionExpiresAt && b.extensionExpiresAt.getTime() <= Date.now()) throw new AppError("EXTENSION_EXPIRED", 409);
    return {
      ...common,
      agreedPriceCents: b.agreedPriceCents,
      extensionStartDate: utcYmd(b.extensionStartDate ?? b.startDate),
      extensionEndDate: utcYmd(b.extensionEndDate ?? b.endDate),
      extensionPriceCents: b.extensionPriceCents,
      expiresAt: b.extensionExpiresAt
    };
  }

  async readContract(userId: string, bookingId: string) {
    const booking = await prisma.booking.findUnique({
      where: { id: bookingId },
      include: { establishment: { include: { owners: { include: { owner: true } } } } }
    });
    if (!booking || booking.status !== "CONFIRMED") throw new AppError("NOT_FOUND", 404);
    const isTenant = booking.userId === userId;
    const isOwner = booking.establishment.owners.some((link) => link.owner.userId === userId);
    if (!isTenant && !isOwner) throw new AppError("FORBIDDEN", 403);
    if (!booking.agreedTermsFrozenAt) await this.freezeContractTerms(bookingId);
    return this.generateContractPdf(bookingId);
  }

  async sendQuittance(
    id: string,
    body: SendQuittanceBody,
    extraAttachments: Array<{ filename: string; content: Buffer; contentType: string }> = [],
    actor?: { userId: string; role: AppRole }
  ) {
    const detail = await this.bookings.findByIdWithUser(id);
    if (!detail) throw new AppError("NOT_FOUND", 404);
    if (actor?.role === "MANAGER") {
      const hidden = await this.monthlyTenantKeys();
      const email = detail.user?.email?.trim().toLowerCase() ?? "";
      if ((detail.user && hidden.ids.has(detail.user.id)) || (email && hidden.emails.has(email))) {
        throw new AppError("FORBIDDEN", 403);
      }
    }
    if (!detail.platform && body.rentCents + body.chargesCents <= 0) throw new AppError("VALIDATION_ERROR", 400);
    if (detail.status !== "CONFIRMED") throw new AppError("STAY_NOT_CONFIRMED", 409);
    const startYmd = detail.startDate.toISOString().slice(0, 10);
    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Paris",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).format(new Date());
    if (startYmd > today) throw new AppError("STAY_NOT_STARTED", 409);
    const email = detail.user?.email?.trim();
    if (!email) throw new AppError("NO_GUEST_EMAIL", 400);
    const owners = await this.bookings.listOwnerContacts();
    const copies = quittanceOwnerCopies(
      owners.map((link) => link.owner),
      email,
      body.bailleurEmail
    );

    await alertUnreachableOwners("quittance", owners.map((link) => link.owner), "Copie de quittance", `quittance:${id}`);
    try {
      await this.mail.sendQuittance({
        to: email,
        copies,
        guestName: detail.user?.profileName,
        bailleurName: body.bailleurName,
        bailleurAddress: body.bailleurAddress,
        bailleurPhone: body.bailleurPhone,
        bailleurEmail: body.bailleurEmail,
        tenantName: body.tenantName,
        tenantAddress: detail.user?.residenceAddress?.trim() || undefined,
        logement: body.logement,
        periodFrom: body.periodFrom,
        periodTo: body.periodTo,
        rentCents: body.rentCents,
        chargesCents: body.chargesCents,
        receivedCents: body.receivedCents,
        paymentDate: body.paymentDate,
        paymentMethod: body.paymentMethod,
        place: body.place,
        issueDate: body.issueDate,
        feeLines: body.feeLines,
        signatures: signaturesForManager(
          owners.map((link) => link.owner),
          actor?.userId ?? "",
          actor?.role ?? "CLIENT"
        ),
        ...(detail.platform ? { platform: detail.platform } : {}),
        ...(await this.platformProofOf(id, detail.platform, detail.platformImageType)),
        furnishedTourism: true,
        extraAttachments
      });
    } catch (e: unknown) {
      const name = e instanceof Error ? e.message : "";
      if (name !== "MAIL_DISABLED") {
        const detail = name.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]");
        console.error("[quittance]", detail || "envoi impossible");
      }
      if (name === "MAIL_DISABLED") throw new AppError("MAIL_DISABLED", 503);
      throw new AppError("MAIL_SEND_FAILED", 502);
    }
    if (actor?.role === "MANAGER") return { ok: true as const };
    return { ok: true as const, to: email, owners: copies.map((copy) => copy.email) };
  }

  private async platformProofOf(id: string, platform: string | null, imageType: string | null) {
    if (!platform || !imageType) return {};
    const row = await this.bookings.findPlatformImage(id);
    if (!row?.platformImage || row.platformImage.byteLength === 0) return {};
    return { platformProof: { platform, image: Buffer.from(row.platformImage) } };
  }

  async adminDetail(id: string, role: AppRole) {
    const booking = await this.bookings.findByIdWithUser(id);
    if (!booking) throw new AppError("NOT_FOUND", 404);
    if (role === "MANAGER") {
      const hidden = await this.monthlyTenantKeys();
      const email = booking.user.email.trim().toLowerCase();
      const name = `${booking.user.firstName ?? ""} ${booking.user.lastName ?? ""}`.trim().toLowerCase();
      const profile = (booking.user.profileName ?? "").trim().toLowerCase();
      if (hidden.ids.has(booking.user.id) || hidden.emails.has(email) || hidden.names.has(name) || hidden.names.has(profile)) {
        booking.user.email = "";
        booking.user.profileName = "";
        booking.user.firstName = "";
        booking.user.lastName = "";
        booking.user.phone = null;
        booking.user.residenceAddress = null;
      }
    }

    const pricing = await this.pricing.computeStayPricingSummary(
      new Date(booking.startDate),
      new Date(booking.endDate)
    );
    const snap = booking.ancillarySnapshot as Array<{ id?: string; label: string; priceCents: number }> | null;
    const ancillaryFees = Array.isArray(snap) ? snap : [];
    const ancillaryTotalCents =
      booking.ancillaryTotalCents ?? ancillaryFees.reduce((s, x) => s + (x.priceCents ?? 0), 0);
    const grandTotalCents = pricing.totalCents == null ? null : pricing.totalCents + ancillaryTotalCents;

    return {
      booking,
      pricing: {
        ...pricing,
        ancillaryFees,
        ancillaryTotalCents,
        grandTotalCents
      }
    };
  }
}
