import { CLEARED_UNPAID, initialSubscriptionStatus, LAST_FREE_YEAR, restoreHidden, subscriptionYear } from "../../shared/subscription.js";
import { DEFAULT_PAGE, type Page } from "../../shared/pagination.js";
import { authQuotaKey } from "../../shared/accountLinks.js";
import { codeQuotaKey } from "../../shared/emailProof.js";
import { prisma } from "../../infra/db.js";
import { AppError } from "../../shared/http.js";
import type { AppRole } from "../../shared/roles.js";
import type { MailService } from "../mail/mail.service.js";
import { getEnv } from "../../config/env.js";
import { noopSocketAccess, type SocketAccess } from "../../infra/socket.js";

export class ComplianceService {
  constructor(
    private readonly mail: MailService,
    private readonly sockets: SocketAccess = noopSocketAccess
  ) {}

  async createReview(userId: string, bookingId: string, rating: number, body: string) {
    const booking = await prisma.booking.findFirst({
      where: { id: bookingId, userId, status: "CONFIRMED" }
    });
    if (!booking) throw new AppError("NOT_FOUND", 404);
    if (booking.endDate.getTime() > Date.now()) throw new AppError("STAY_NOT_FINISHED", 409);
    if (rating < 1 || rating > 5) throw new AppError("INVALID_RATING", 400);
    const review = await prisma.review.upsert({
      where: { bookingId },
      create: {
        bookingId,
        establishmentId: booking.establishmentId,
        authorId: userId,
        rating,
        body: body.trim(),
        status: "PENDING"
      },
      update: { rating, body: body.trim(), status: "PENDING" }
    });
    return { id: review.id, status: review.status };
  }

  async moderateReview(role: AppRole, reviewId: string, status: "PUBLISHED" | "REJECTED") {
    if (role !== "ADMIN") throw new AppError("FORBIDDEN", 403);
    const review = await prisma.review.update({ where: { id: reviewId }, data: { status } });
    return { id: review.id, status: review.status };
  }

  async replyReview(userId: string, role: AppRole, reviewId: string, reply: string) {
    const review = await prisma.review.findUnique({
      where: { id: reviewId },
      include: { establishment: { include: { owners: { include: { owner: true } }, members: true } } }
    });
    if (!review) throw new AppError("NOT_FOUND", 404);
    const allowed =
      role === "ADMIN" ||
      review.establishment.members.some((member) => member.userId === userId) ||
      review.establishment.owners.some((link) => link.owner.userId === userId);
    if (!allowed) throw new AppError("FORBIDDEN", 403);
    const updated = await prisma.review.update({
      where: { id: reviewId },
      data: { ownerReply: reply.trim(), ownerRepliedAt: new Date() }
    });
    return { id: updated.id, ownerReply: updated.ownerReply };
  }

  async listUnverifiedListings(page: Page = DEFAULT_PAGE) {
    const rows = await prisma.establishment.findMany({
      where: { identityRestoreStatus: { not: null } },
      orderBy: [{ name: "asc" }, { id: "asc" }],
      ...page,
      select: {
        id: true,
        name: true,
        owners: { select: { owner: { select: { id: true, firstName: true, lastName: true, email: true, phone: true } } } }
      }
    });
    return rows.map((row) => ({ id: row.id, name: row.name, owners: row.owners.map((link) => link.owner) }));
  }

  listPendingReviews(role: AppRole, page: Page = DEFAULT_PAGE) {
    if (role !== "ADMIN") throw new AppError("FORBIDDEN", 403);
    return prisma.review.findMany({
      where: { status: "PENDING" },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      ...page,
      include: { establishment: { select: { name: true } }, author: { select: { email: true } } }
    });
  }

  listPublishedReviews(userId: string, role: AppRole, page: Page = DEFAULT_PAGE) {
    return prisma.review.findMany({
      where: {
        status: "PUBLISHED",
        ...(role === "ADMIN"
          ? {}
          : role === "MANAGER"
            ? { establishment: { members: { some: { userId } } } }
            : {
                establishment: {
                  OR: [{ members: { some: { userId } } }, { owners: { some: { owner: { userId } } } }]
                }
              })
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      ...page,
      include: { establishment: { select: { name: true } } }
    });
  }

  listUserReports(role: AppRole) {
    if (role !== "ADMIN") throw new AppError("FORBIDDEN", 403);
    return prisma.userReport.findMany({
      take: 200,
      orderBy: { createdAt: "desc" },
      include: {
        reporter: { select: { email: true, profileName: true } },
        reported: { select: { id: true, email: true, profileName: true, blockedAt: true } }
      }
    });
  }

  listDeletionRequests(role: AppRole) {
    if (role !== "ADMIN") throw new AppError("FORBIDDEN", 403);
    return prisma.user.findMany({
      where: { deletionRequestedAt: { not: null }, email: { not: { startsWith: "deleted-" } } },
      orderBy: { deletionRequestedAt: "desc" },
      take: 200,
      select: { id: true, email: true, profileName: true, deletionRequestedAt: true, role: true }
    });
  }

  async reportUser(reporterId: string, reportedId: string, reason: string) {
    if (reporterId === reportedId) throw new AppError("INVALID_REPORT", 400);
    const reported = await prisma.user.findUnique({ where: { id: reportedId } });
    if (!reported) throw new AppError("NOT_FOUND", 404);
    const row = await prisma.userReport.create({
      data: { reporterId, reportedId, reason: reason.trim() }
    });
    this.mail.notifyNotice({
      to: getEnv().ADMIN_EMAIL,
      subject: "Signalement d’un locataire",
      text: `Un compte a été signalé. Motif : ${reason.trim()}`,
      event: `user-report:${row.id}`
    });
    return { id: row.id };
  }

  async blockUser(role: AppRole, userId: string) {
    if (role !== "ADMIN") throw new AppError("FORBIDDEN", 403);
    await prisma.user.update({
      where: { id: userId },
      data: { blockedAt: new Date(), sessionVersion: { increment: 1 } }
    });
    await this.sockets.refreshUser(userId);
    return { ok: true as const };
  }

  async requestDeletion(userId: string) {
    await prisma.user.update({ where: { id: userId }, data: { deletionRequestedAt: new Date() } });
    this.mail.notifyNotice({
      to: getEnv().ADMIN_EMAIL,
      subject: "Demande de suppression de compte",
      text: "Un utilisateur a demandé la suppression de son compte et de ses données."
    });
    return { ok: true as const };
  }

  async completeDeletion(role: AppRole, userId: string) {
    if (role !== "ADMIN") throw new AppError("FORBIDDEN", 403);
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new AppError("NOT_FOUND", 404);
    await prisma.$transaction(async (tx) => {
      await tx.emailProof.deleteMany({ where: { email: user.email.trim().toLowerCase() } });
      await tx.authMailQuota.deleteMany({ where: { key: { in: [authQuotaKey(user.email), codeQuotaKey(user.email)] } } });
      await tx.mailOutbox.deleteMany({ where: { toEmail: user.email.trim().toLowerCase() } });
      await tx.message.updateMany({
        where: { senderId: userId },
        data: { body: "[message supprimé]" }
      });
      await tx.review.updateMany({
        where: { authorId: userId },
        data: { body: "[avis supprimé]", ownerReply: null, rating: 0, status: "REJECTED" }
      });
      await tx.booking.updateMany({
        where: { userId },
        data: { notes: null, equipment: null }
      });
      await tx.establishmentMember.deleteMany({ where: { userId } });
      const owners = await tx.owner.findMany({ where: { userId }, select: { id: true, identityVerifiedAt: true } });
      for (const owner of owners) {
        if (owner.identityVerifiedAt) {
          // P1 : un bien qui perd son dernier propriétaire vérifié quitte le catalogue.
          await tx.establishment.updateMany({
            where: {
              publicationStatus: { in: ["PUBLISHED", "PENDING_WITHDRAWAL"] },
              owners: { some: { ownerId: owner.id }, none: { ownerId: { not: owner.id }, owner: { identityVerifiedAt: { not: null } } } }
            },
            data: { publicationStatus: "HIDDEN", isVisible: false, identityRestoreStatus: null, restoreVisible: null, archivedStatus: null, ...CLEARED_UNPAID }
          });
        }
        await tx.owner.update({
          where: { id: owner.id },
          data: {
            userId: null,
            email: null,
            phone: null,
            address: null,
            firstName: "",
            lastName: "—",
            signaturePng: null,
            companyName: null,
            identityVerifiedAt: null,
            isCompany: false
          }
        });
        const owned = await tx.establishmentOwner.findMany({
          where: { ownerId: owner.id },
          select: { establishmentId: true }
        });
        for (const link of owned) {
          const otherOwners = await tx.establishmentOwner.findMany({
            where: { establishmentId: link.establishmentId, ownerId: { not: owner.id } },
            include: { owner: { select: { userId: true } } }
          });
          const hasActiveCoOwner = otherOwners.some((other) => other.owner.userId);
          if (!hasActiveCoOwner) {
            await tx.icalFeed.deleteMany({ where: { establishmentId: link.establishmentId } });
            await tx.icalExport.deleteMany({ where: { establishmentId: link.establishmentId } });
            await tx.establishment.update({
              where: { id: link.establishmentId },
              data: {
                tenantName: null,
                tenantEmail: null,
                publicationStatus: "HIDDEN",
                isVisible: false,
                identityRestoreStatus: null,
                restoreVisible: null,
                archivedStatus: null,
                ...CLEARED_UNPAID
              }
            });
            await tx.siteSettings.updateMany({
              where: { establishmentId: link.establishmentId },
              data: {
                ownerName: null,
                address: null,
                phone: null,
                publicEmail: null,
                latitude: null,
                longitude: null
              }
            });
          }
        }
        await tx.quittance.updateMany({
          where: { owners: { some: { ownerId: owner.id } } },
          data: {
            bailleurName: "",
            bailleurAddress: "",
            bailleurPhone: "",
            bailleurEmail: "",
            tenantName: "",
            sentTo: "",
            place: "",
            logement: ""
          }
        });
        await tx.rentReceipt.updateMany({
          where: { establishment: { owners: { some: { ownerId: owner.id } } } },
          data: {
            bailleurName: "",
            bailleurAddress: "",
            bailleurPhone: "",
            bailleurEmail: "",
            sentTo: "",
            place: "",
            logement: ""
          }
        });
      }
      const tenants = await tx.monthlyTenant.findMany({ where: { userId }, select: { id: true } });
      for (const tenant of tenants) {
        await tx.monthlyTenant.update({
          where: { id: tenant.id },
          data: {
            userId: null,
            email: null,
            phone: null,
            birthDate: null,
            nationality: null,
            visaNumber: null,
            formerAddress: null,
            name: "—",
            firstName: "",
            lastName: "—"
          }
        });
        await tx.rentReceipt.updateMany({
          where: { tenantId: tenant.id },
          data: {
            sentTo: "",
            bailleurName: "",
            bailleurAddress: "",
            bailleurPhone: "",
            bailleurEmail: "",
            place: "",
            logement: ""
          }
        });
        await tx.establishment.updateMany({
          where: { monthlyTenants: { some: { id: tenant.id } } },
          data: { tenantName: null, tenantEmail: null }
        });
        await tx.quittance.updateMany({
          where: { tenants: { some: { tenantId: tenant.id } } },
          data: {
            tenantName: "",
            sentTo: "",
            bailleurName: "",
            bailleurAddress: "",
            bailleurPhone: "",
            bailleurEmail: "",
            place: "",
            logement: ""
          }
        });
        await tx.chargeRegularization.updateMany({
          where: { tenantId: tenant.id },
          data: { notes: "" }
        });
      }
      await tx.user.update({
        where: { id: userId },
        data: {
          email: `deleted-${userId}@deleted.local`,
          profileName: null,
          firstName: null,
          lastName: null,
          phone: null,
          residenceAddress: null,
          passwordHash: "deleted",
          passwordSetupTokenHash: null,
          passwordSetupExpires: null,
          passwordSetupSeed: null,
          selfRegistered: false,
          isGuest: true,
          role: "CLIENT",
          blockedAt: new Date(),
          deletionRequestedAt: user.deletionRequestedAt ?? new Date(),
          sessionVersion: { increment: 1 }
        }
      });
    });
    await this.sockets.refreshUser(userId);
    return { ok: true as const };
  }

  /**
   * C4 rattrapage idempotent : purge les données personnelles des fiches
   * propriétaire/locataire détachées de tout compte (anciennes suppressions
   * et fiches créées sans compte). Un bien en copropriété active reste publié.
   */
  async purgeOrphanPersonalData(role: AppRole) {
    if (role !== "ADMIN") throw new AppError("FORBIDDEN", 403);
    let ownersPurged = 0;
    let tenantsPurged = 0;
    await prisma.$transaction(async (tx) => {
      const orphanOwners = await tx.owner.findMany({
        where: {
          userId: null,
          OR: [
            { email: { not: null } },
            { phone: { not: null } },
            { address: { not: null } },
            { signaturePng: { not: null } },
            { companyName: { not: null } },
            { lastName: { notIn: ["—", ""] } },
            { firstName: { not: "" } }
          ]
        },
        select: { id: true, identityVerifiedAt: true }
      });
      for (const owner of orphanOwners) {
        if (owner.identityVerifiedAt) {
          // P1 : un bien qui perd son dernier propriétaire vérifié quitte le catalogue.
          await tx.establishment.updateMany({
            where: {
              publicationStatus: { in: ["PUBLISHED", "PENDING_WITHDRAWAL"] },
              owners: { some: { ownerId: owner.id }, none: { ownerId: { not: owner.id }, owner: { identityVerifiedAt: { not: null } } } }
            },
            data: { publicationStatus: "HIDDEN", isVisible: false, identityRestoreStatus: null, restoreVisible: null, archivedStatus: null, ...CLEARED_UNPAID }
          });
        }
        await tx.owner.update({
          where: { id: owner.id },
          data: {
            email: null,
            phone: null,
            address: null,
            firstName: "",
            lastName: "—",
            signaturePng: null,
            companyName: null,
            identityVerifiedAt: null,
            isCompany: false
          }
        });
        ownersPurged += 1;
        const owned = await tx.establishmentOwner.findMany({
          where: { ownerId: owner.id },
          select: { establishmentId: true }
        });
        for (const link of owned) {
          const otherOwners = await tx.establishmentOwner.findMany({
            where: { establishmentId: link.establishmentId, ownerId: { not: owner.id } },
            include: { owner: { select: { userId: true } } }
          });
          if (otherOwners.some((other) => other.owner.userId)) continue;
          await tx.establishment.update({
            where: { id: link.establishmentId },
            data: { tenantName: null, tenantEmail: null, publicationStatus: "HIDDEN", isVisible: false, identityRestoreStatus: null, restoreVisible: null, archivedStatus: null, ...CLEARED_UNPAID }
          });
          await tx.siteSettings.updateMany({
            where: { establishmentId: link.establishmentId },
            data: { ownerName: null, address: null, phone: null, publicEmail: null, latitude: null, longitude: null }
          });
        }
        await tx.quittance.updateMany({
          where: { owners: { some: { ownerId: owner.id } } },
          data: { bailleurName: "", bailleurAddress: "", bailleurPhone: "", bailleurEmail: "", tenantName: "", sentTo: "", place: "", logement: "" }
        });
        await tx.rentReceipt.updateMany({
          where: { establishment: { owners: { some: { ownerId: owner.id } } } },
          data: { bailleurName: "", bailleurAddress: "", bailleurPhone: "", bailleurEmail: "", sentTo: "", place: "", logement: "" }
        });
      }
      const orphanTenants = await tx.monthlyTenant.findMany({
        where: {
          userId: null,
          OR: [
            { email: { not: null } },
            { phone: { not: null } },
            { birthDate: { not: null } },
            { nationality: { not: null } },
            { visaNumber: { not: null } },
            { formerAddress: { not: null } },
            { name: { notIn: ["—", ""] } },
            { lastName: { notIn: ["—", ""] } }
          ]
        },
        select: { id: true, establishmentId: true }
      });
      for (const tenant of orphanTenants) {
        await tx.monthlyTenant.update({
          where: { id: tenant.id },
          data: {
            email: null,
            phone: null,
            birthDate: null,
            nationality: null,
            visaNumber: null,
            formerAddress: null,
            name: "—",
            firstName: "",
            lastName: "—"
          }
        });
        tenantsPurged += 1;
        await tx.establishment.updateMany({
          where: { id: tenant.establishmentId },
          data: { tenantName: null, tenantEmail: null }
        });
        await tx.rentReceipt.updateMany({
          where: { tenantId: tenant.id },
          data: { sentTo: "", bailleurName: "", bailleurAddress: "", bailleurPhone: "", bailleurEmail: "", place: "", logement: "" }
        });
        await tx.quittance.updateMany({
          where: { tenants: { some: { tenantId: tenant.id } } },
          data: { tenantName: "", sentTo: "", bailleurName: "", bailleurAddress: "", bailleurPhone: "", bailleurEmail: "", place: "", logement: "" }
        });
        await tx.chargeRegularization.updateMany({ where: { tenantId: tenant.id }, data: { notes: "" } });
      }
    });
    return { ok: true as const, ownersPurged, tenantsPurged };
  }

  async reportListing(establishmentId: string, reason: string) {
    const lodging = await prisma.establishment.findUnique({ where: { id: establishmentId } });
    if (!lodging) throw new AppError("NOT_FOUND", 404);
    const row = await prisma.listingReport.create({
      data: { establishmentId, reason: reason.trim() }
    });
    this.mail.notifyNotice({
      to: getEnv().ADMIN_EMAIL,
      subject: "Signalement d’une annonce",
      text: `L’annonce « ${lodging.name} » a été signalée. Contactez d’abord le propriétaire avant toute mesure.`,
      event: `listing-report:${row.id}`
    });
    return { id: row.id };
  }

  async markListingOwnerContacted(role: AppRole, reportId: string) {
    if (role !== "ADMIN") throw new AppError("FORBIDDEN", 403);
    const row = await prisma.listingReport.update({
      where: { id: reportId },
      data: { ownerContactedAt: new Date() }
    });
    return { id: row.id, ownerContactedAt: row.ownerContactedAt };
  }

  async hideListingAfterContact(role: AppRole, reportId: string) {
    if (role !== "ADMIN") throw new AppError("FORBIDDEN", 403);
    const report = await prisma.listingReport.findUnique({ where: { id: reportId } });
    if (!report) throw new AppError("NOT_FOUND", 404);
    if (!report.ownerContactedAt) throw new AppError("OWNER_NOT_CONTACTED", 409);
    // Une seule écriture sous verrou de ligne : un désarchivage intercalé ne
    // peut pas republier entre l’effacement de l’attente et celui de l’archive.
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Establishment" WHERE id = ${report.establishmentId} FOR UPDATE`;
      const current = await tx.establishment.findUnique({
        where: { id: report.establishmentId },
        select: { archivedAt: true }
      });
      if (!current) throw new AppError("NOT_FOUND", 404);
      await tx.establishment.update({
        where: { id: report.establishmentId },
        data: {
          publicationStatus: "HIDDEN",
          isVisible: false,
          identityRestoreStatus: null,
          restoreVisible: null,
          ...CLEARED_UNPAID,
          ...(current.archivedAt ? { archivedStatus: "HIDDEN" as const } : {})
        }
      });
    });
    return { ok: true as const };
  }

  listListingReports(role: AppRole) {
    if (role !== "ADMIN") throw new AppError("FORBIDDEN", 403);
    return prisma.listingReport.findMany({
      take: 200,
      orderBy: { createdAt: "desc" },
      include: { establishment: { select: { name: true } } }
    });
  }

  async upsertChargeRegularization(
    userId: string,
    role: AppRole,
    establishmentId: string,
    tenantId: string,
    input: { year: number; chargesDueCents: number; chargesPaidCents: number; notes?: string }
  ) {
    if (role !== "ADMIN" && role !== "OWNER") throw new AppError("FORBIDDEN", 403);
    const lodging = await prisma.establishment.findFirst({
      where:
        role === "ADMIN"
          ? { id: establishmentId }
          : {
              id: establishmentId,
              OR: [{ members: { some: { userId } } }, { owners: { some: { owner: { userId } } } }]
            }
    });
    if (!lodging) throw new AppError("NOT_FOUND", 404);
    if (lodging.rentalKind !== "UNFURNISHED_MONTHLY") throw new AppError("NOT_MONTHLY_RENTAL", 409);
    const tenant = await prisma.monthlyTenant.findFirst({ where: { id: tenantId, establishmentId } });
    if (!tenant) throw new AppError("NOT_FOUND", 404);
    return prisma.chargeRegularization.upsert({
      where: { tenantId_year: { tenantId, year: input.year } },
      create: {
        tenantId,
        establishmentId,
        year: input.year,
        chargesDueCents: input.chargesDueCents,
        chargesPaidCents: input.chargesPaidCents,
        notes: input.notes?.trim() ?? ""
      },
      update: {
        chargesDueCents: input.chargesDueCents,
        chargesPaidCents: input.chargesPaidCents,
        notes: input.notes?.trim() ?? ""
      }
    });
  }

  async ownerSubscription(userId: string, role: AppRole) {
    const year = subscriptionYear();
    const owner = await prisma.owner.findUnique({ where: { userId } });
    if (!owner && role !== "ADMIN") throw new AppError("NOT_FOUND", 404);
    if (!owner) return { year, status: initialSubscriptionStatus(year), freeIn2027: true };
    const row = await prisma.ownerSubscription.upsert({
      where: { ownerId_year: { ownerId: owner.id, year } },
      create: { ownerId: owner.id, year, status: initialSubscriptionStatus(year) },
      update: {}
    });
    return { year: row.year, status: row.status, freeIn2027: true, paymentEnabled: false };
  }

  /** T7 : ne remet en ligne que les biens masqués pour impayé, dans leur état d’origine. */
  async markSubscriptionPaid(role: AppRole, ownerId: string, year = subscriptionYear()) {
    if (role !== "ADMIN") throw new AppError("FORBIDDEN", 403);
    if (!Number.isInteger(year) || year < 2000 || year > subscriptionYear() + 5) throw new AppError("INVALID_YEAR", 400);
    const owner = await prisma.owner.findUnique({ where: { id: ownerId } });
    if (!owner) throw new AppError("NOT_FOUND", 404);
    const status = year <= LAST_FREE_YEAR ? ("FREE" as const) : ("PAID" as const);
    await prisma.$transaction(async (tx) => {
      const settled = { status, reminderCount: 0, reminderAt: null };
      await tx.ownerSubscription.upsert({
        where: { ownerId_year: { ownerId, year } },
        create: { ownerId, year, ...settled },
        update: settled
      });
      await restoreHidden(tx, { owners: { some: { ownerId } }, hiddenForUnpaid: true });
    });
    return { year, status, paymentEnabled: false };
  }
}
