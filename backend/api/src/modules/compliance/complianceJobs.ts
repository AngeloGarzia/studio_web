import { initialSubscriptionStatus, LAST_FREE_YEAR, subscriptionYear, subscriptionYearsToPrepare, UNPAID_OWNER } from "../../shared/subscription.js";
import { randomUUID } from "node:crypto";
import { prisma } from "../../infra/db.js";
import {
  BOOKING_REMIND_BEFORE_MS,
  CALENDAR_STALE_MS,
  REMINDER_GAP_MS,
  REMINDERS_BEFORE_HIDE
} from "../../shared/publicCatalog.js";
import type { MailService } from "../mail/mail.service.js";
import { logMailFailure, mailErrorText } from "../mail/mailOutbox.js";
import { parseUiLocale } from "../../shared/uiLocale.js";
import { mailCopy } from "../mail/mailCopy.js";

const HOUR_MS = 60 * 60 * 1000;
const LOCK_NAME = "compliance";
const LOCK_MS = 30 * 60 * 1000;

type OwnerLink = { owner: { email: string | null; firstName: string; lastName: string } };

async function isolated(label: string, fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (error) {
    console.error(`[compliance] ${label} : ${mailErrorText(error)}`);
  }
}

async function acquireLock(holder: string): Promise<boolean> {
  const now = new Date();
  await prisma.jobLock.createMany({ data: [{ name: LOCK_NAME, holder: "", lockedUntil: new Date(0) }], skipDuplicates: true });
  const taken = await prisma.jobLock.updateMany({
    where: { name: LOCK_NAME, lockedUntil: { lte: now } },
    data: { holder, lockedUntil: new Date(now.getTime() + LOCK_MS) }
  });
  return taken.count === 1;
}

export async function runComplianceJobs(mail: MailService, now = new Date()): Promise<void> {
  const holder = randomUUID();
  if (!(await acquireLock(holder))) return;
  try {
    await isolated("codes e-mail", () => prisma.emailProof.deleteMany({ where: { windowStart: { lt: new Date(now.getTime() - HOUR_MS) } } }));
    await isolated("réservations", () => expireBookings(mail, now));
    await isolated("calendriers", () => remindCalendars(mail, now));
    await isolated("préparation abonnements", () => prepareSubscriptions(now));
    await isolated("abonnements", () => remindSubscriptions(mail, now));
  } finally {
    await prisma.jobLock.updateMany({ where: { name: LOCK_NAME, holder }, data: { lockedUntil: new Date(0) } });
  }
}

const reachable = (owners: OwnerLink[]) => owners.some((link) => Boolean(link.owner.email?.trim()));

/** Aucun propriétaire joignable : l’admin est prévenu une fois par clé. */
async function alertUnreachable(mail: MailService, key: string, text: string): Promise<boolean> {
  console.warn(`[compliance] propriétaire injoignable ${key}`);
  const claimed = await prisma.jobAlert.createMany({ data: [{ key }], skipDuplicates: true });
  if (claimed.count === 0) return true;
  let sent = false;
  try {
    sent = await mail.sendAdminNotice("Propriétaire injoignable par e-mail", text);
  } catch (error) {
    logMailFailure("admin-unreachable", error);
  }
  if (!sent) await prisma.jobAlert.deleteMany({ where: { key } });
  return sent;
}

async function expireBookings(mail: MailService, now: Date) {
  const pending = await prisma.booking.findMany({
    where: { status: "PENDING", respondBy: { not: null } },
    include: { user: true, establishment: { include: { owners: { include: { owner: true } } } } }
  });
  for (const booking of pending) {
    await isolated(`réservation ${booking.id}`, async () => {
      if (!booking.respondBy) return;
      const remindAt = new Date(booking.respondBy.getTime() - BOOKING_REMIND_BEFORE_MS);
      if (!booking.reminderSentAt && now.getTime() >= remindAt.getTime() && now.getTime() < booking.respondBy.getTime()) {
        const owners = booking.establishment.owners;
        if (!reachable(owners)) {
          await alertUnreachable(
            mail,
            `booking:${booking.id}`,
            `Une demande de réservation pour « ${booking.establishment.name} » expire bientôt et aucun propriétaire n’a d’adresse e-mail.`
          );
          return;
        }
        const sent = await sendOwnerReminders(
          mail,
          owners,
          "Rappel : une demande de réservation attend votre réponse",
          "Une demande de réservation expire dans moins de 6 heures si vous n’y répondez pas."
        );
        if (sent) await prisma.booking.updateMany({ where: { id: booking.id }, data: { reminderSentAt: now } });
      }
      if (now.getTime() >= booking.respondBy.getTime()) {
        const expired = await prisma.booking.updateMany({
          where: { id: booking.id, status: "PENDING" },
          data: { status: "EXPIRED" }
        });
        if (expired.count === 0) return;
        if (booking.user?.email) {
          const locale = parseUiLocale(booking.guestLocale === "en" || booking.user.preferredLocale === "en" ? "en" : "fr");
          const copy = mailCopy(locale);
          mail.notifyNotice({
            to: booking.user.email,
            name: booking.user.profileName,
            subject: copy.expiredSubject,
            text: copy.expiredText,
            locale
          });
        }
      }
    });
  }
}

async function sendOwnerReminders(mail: MailService, owners: OwnerLink[], subject: string, text: string): Promise<boolean> {
  let sent = false;
  for (const link of owners) {
    const email = link.owner.email?.trim();
    if (!email) continue;
    try {
      const ok = await mail.sendNotice({
        to: email,
        name: `${link.owner.firstName} ${link.owner.lastName}`.trim(),
        subject,
        text
      });
      if (ok) sent = true;
    } catch (error) {
      /* l’échec d’un destinataire n’empêche pas de compter un envoi réussi */
      logMailFailure("reminder", error);
    }
  }
  return sent;
}

async function remindCalendars(mail: MailService, now: Date) {
  const lodgings = await prisma.establishment.findMany({
    where: { publicationStatus: "PUBLISHED" },
    include: { owners: { include: { owner: true } } }
  });
  for (const lodging of lodgings) {
    await isolated(`calendrier ${lodging.id}`, async () => {
      const updatedAt = lodging.calendarUpdatedAt ?? lodging.updatedAt;
      if (now.getTime() - updatedAt.getTime() < CALENDAR_STALE_MS) {
        if (lodging.calendarReminderCount > 0) {
          await prisma.establishment.update({
            where: { id: lodging.id },
            data: { calendarReminderCount: 0, calendarReminderAt: null }
          });
        }
        return;
      }
      const last = lodging.calendarReminderAt;
      const marker = (d: Date) => `calendar-noemail:${lodging.id}:${d.getTime()}`;
      const unreachable = !reachable(lodging.owners);
      if (unreachable && !(last && lodging.calendarReminderCount > 0 && (await prisma.jobAlert.findUnique({ where: { key: marker(last) } })))) {
        // Décision du 2 janvier 2027 : l’alerte admin confirmée vaut avis initial et lance le compteur.
        const alerted = await alertUnreachable(
          mail,
          marker(now),
          `Le calendrier de « ${lodging.name} » n’est plus à jour et aucun propriétaire n’a d’adresse e-mail. Sans mise à jour, le logement sera masqué après 3 échéances de 48 heures, puis 48 heures supplémentaires.`
        );
        if (alerted) {
          await prisma.establishment.update({ where: { id: lodging.id }, data: { calendarReminderCount: 1, calendarReminderAt: now } });
        }
        return;
      }
      if (last && now.getTime() - last.getTime() < REMINDER_GAP_MS) return;
      if (lodging.calendarReminderCount >= REMINDERS_BEFORE_HIDE) {
        await prisma.establishment.update({
          where: { id: lodging.id },
          data: { publicationStatus: "HIDDEN", isVisible: false }
        });
        return;
      }
      if (unreachable) {
        await prisma.$transaction([
          prisma.jobAlert.createMany({ data: [{ key: marker(now) }], skipDuplicates: true }),
          prisma.establishment.update({
            where: { id: lodging.id },
            data: { calendarReminderCount: lodging.calendarReminderCount + 1, calendarReminderAt: now }
          })
        ]);
        return;
      }
      const nextCount = lodging.calendarReminderCount + 1;
      const sent = await sendOwnerReminders(
        mail,
        lodging.owners,
        nextCount === 1 ? "Mettez à jour le calendrier de votre logement" : `Relance ${nextCount - 1} : calendrier non mis à jour`,
        nextCount === 1
          ? `Le calendrier de « ${lodging.name} » n’a pas été mis à jour depuis 30 jours. Merci de le vérifier.`
          : `Le calendrier de « ${lodging.name} » n’est toujours pas à jour. Après l’avis initial et 3 relances restées sans effet, le logement sera masqué.`
      );
      if (!sent) return;
      await prisma.establishment.update({
        where: { id: lodging.id },
        data: { calendarReminderCount: nextCount, calendarReminderAt: now }
      });
    });
  }
}

const PUBLIC_STATUSES = ["PUBLISHED", "PENDING_WITHDRAWAL"] as const;

/** Prépare l’année en cours et, dès décembre, l’année suivante. */
async function prepareSubscriptions(now: Date) {
  for (const year of subscriptionYearsToPrepare(now)) {
    const owners = await prisma.owner.findMany({
      where: { subscriptions: { none: { year } }, establishments: { some: { establishment: { archivedAt: null } } } },
      select: { id: true },
      take: 1000
    });
    if (owners.length) {
      await prisma.ownerSubscription.createMany({
        data: owners.map((o) => ({ ownerId: o.id, year, status: initialSubscriptionStatus(year) })),
        skipDuplicates: true
      });
    }
  }
}

async function remindSubscriptions(mail: MailService, now: Date) {
  const year = subscriptionYear(now);
  if (year <= LAST_FREE_YEAR) return;
  const visible = { archivedAt: null, publicationStatus: { in: [...PUBLIC_STATUSES] } };
  const rows = await prisma.ownerSubscription.findMany({
    where: {
      year: { gt: LAST_FREE_YEAR, lte: year },
      status: { in: ["DUE", "OVERDUE"] },
      owner: { establishments: { some: { establishment: visible } } }
    },
    orderBy: { year: "asc" },
    include: { owner: true }
  });
  const handled = new Set<string>();
  for (const row of rows) {
    // Une seule échéance à la fois par propriétaire, la plus ancienne.
    if (handled.has(row.ownerId)) continue;
    handled.add(row.ownerId);
    await isolated(`abonnement ${row.id}`, async () => {
      const last = row.reminderAt;
      if (last && now.getTime() - last.getTime() < REMINDER_GAP_MS) return;
      // Un paiement enregistré entre-temps l’emporte.
      const unchanged = { id: row.id, status: row.status, reminderCount: row.reminderCount };
      if (row.reminderCount >= REMINDERS_BEFORE_HIDE) {
        await prisma.$transaction(async (tx) => {
          const { count } = await tx.ownerSubscription.updateMany({ where: unchanged, data: { status: "HIDDEN" } });
          if (count === 0) return;
          for (const status of PUBLIC_STATUSES) {
            await tx.establishment.updateMany({
              where: { archivedAt: null, publicationStatus: status, owners: { some: { ownerId: row.ownerId } } },
              data: { publicationStatus: "HIDDEN", isVisible: false, hiddenForUnpaid: true, unpaidRestoreStatus: status }
            });
          }
        });
        return;
      }
      const nextCount = row.reminderCount + 1;
      const sent = await sendOwnerReminders(
        mail,
        [{ owner: row.owner }],
        nextCount === 1 ? `Abonnement ${row.year} à régler` : `Relance ${nextCount - 1} : abonnement ${row.year} impayé`,
        `Votre abonnement propriétaire ${row.year} n’est pas réglé. Après l’avis initial et 3 relances restées sans effet, vos logements seront masqués. Contactez l’administrateur : aucun paiement n’est perçu via balaruc.fr.`
      );
      if (!sent) return;
      await prisma.ownerSubscription.updateMany({
        where: unchanged,
        data: { status: "OVERDUE", reminderCount: nextCount, reminderAt: now }
      });
    });
  }
  // Bien remis en ligne alors qu’un impayé court toujours.
  for (const status of PUBLIC_STATUSES) {
    await prisma.establishment.updateMany({
      where: { archivedAt: null, publicationStatus: status, owners: { some: UNPAID_OWNER } },
      data: { publicationStatus: "HIDDEN", isVisible: false, hiddenForUnpaid: true, unpaidRestoreStatus: status }
    });
  }
}

const NO_VERIFIED_OWNER = { owners: { none: { owner: { identityVerifiedAt: { not: null } } } } };

/** P1 sans exception pour l’existant : tout bien public sans propriétaire vérifié est masqué. */
export async function enforceVerifiedOwners(mail: MailService): Promise<void> {
  const rows = await prisma.establishment.findMany({
    where: { publicationStatus: { in: ["PUBLISHED", "PENDING_WITHDRAWAL"] }, ...NO_VERIFIED_OWNER },
    include: { owners: { include: { owner: { include: { user: { select: { email: true } } } } } } },
    orderBy: { id: "asc" },
    take: 500
  });
  for (const lodging of rows) {
    await isolated(`identité ${lodging.id}`, async () => {
      const { count } = await prisma.establishment.updateMany({
        where: { id: lodging.id, publicationStatus: lodging.publicationStatus, ...NO_VERIFIED_OWNER },
        data: { publicationStatus: "HIDDEN", isVisible: false, identityRestoreStatus: lodging.publicationStatus }
      });
      if (count === 0) return;
      for (const { owner } of lodging.owners) {
        const to = owner.email?.trim() || owner.user?.email;
        if (!to) continue;
        mail.notifyNotice({
          to,
          name: `${owner.firstName} ${owner.lastName}`.trim(),
          subject: "Votre logement est masqué en attendant la vérification de votre identité",
          text: `Le logement « ${lodging.name} » n’apparaît plus sur balaruc.fr, car l’identité de son propriétaire n’a pas encore été vérifiée. Contactez l’administrateur pour la faire vérifier : le logement sera alors remis en ligne.`
        });
      }
    });
  }
}

export function startComplianceJobs(mail: MailService): void {
  const run = () => {
    void isolated("identités", () => enforceVerifiedOwners(mail)).then(() => runComplianceJobs(mail)).catch((error: unknown) => {
      const detail = error instanceof Error ? error.message : "jobs impossibles";
      console.error("[compliance]", detail);
    });
  };
  run();
  setInterval(run, HOUR_MS).unref();
  setInterval(() => void isolated("file e-mails", () => mail.retryOutbox()), 5 * 60 * 1000).unref();
}
