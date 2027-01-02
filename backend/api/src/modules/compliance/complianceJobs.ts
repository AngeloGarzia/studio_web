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
    await isolated("abonnements", () => remindSubscriptions(mail, now));
  } finally {
    await prisma.jobLock.updateMany({ where: { name: LOCK_NAME, holder }, data: { lockedUntil: new Date(0) } });
  }
}

const reachable = (owners: OwnerLink[]) => owners.some((link) => Boolean(link.owner.email?.trim()));

/** Aucun propriétaire joignable : l’admin est prévenu une fois, aucune relance n’est comptée. */
async function alertUnreachable(mail: MailService, key: string, text: string) {
  console.warn(`[compliance] propriétaire injoignable ${key}`);
  const claimed = await prisma.jobAlert.createMany({ data: [{ key }], skipDuplicates: true });
  if (claimed.count === 0) return;
  let sent = false;
  try {
    sent = await mail.sendAdminNotice("Propriétaire injoignable par e-mail", text);
  } catch (error) {
    logMailFailure("admin-unreachable", error);
  }
  if (!sent) await prisma.jobAlert.deleteMany({ where: { key } });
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
      if (last && now.getTime() - last.getTime() < REMINDER_GAP_MS) return;
      if (lodging.calendarReminderCount >= REMINDERS_BEFORE_HIDE) {
        await prisma.establishment.update({
          where: { id: lodging.id },
          data: { publicationStatus: "HIDDEN", isVisible: false }
        });
        return;
      }
      if (!reachable(lodging.owners)) {
        await alertUnreachable(
          mail,
          `calendar:${lodging.id}:${updatedAt.getTime()}`,
          `Le calendrier de « ${lodging.name} » n’est plus à jour et aucun propriétaire n’a d’adresse e-mail. Aucune relance n’est comptée.`
        );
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

async function remindSubscriptions(mail: MailService, now: Date) {
  const year = now.getFullYear();
  if (year === 2027) return;
  const rows = await prisma.ownerSubscription.findMany({
    where: { year, status: { in: ["DUE", "OVERDUE"] } },
    include: { owner: { include: { establishments: { include: { establishment: true } } } } }
  });
  for (const row of rows) {
    await isolated(`abonnement ${row.id}`, async () => {
      if (row.status === "PAID" || row.status === "FREE") return;
      const last = row.reminderAt;
      if (last && now.getTime() - last.getTime() < REMINDER_GAP_MS) return;
      const nextCount = row.reminderCount + 1;
      if (row.reminderCount >= REMINDERS_BEFORE_HIDE) {
        await prisma.ownerSubscription.update({
          where: { id: row.id },
          data: { status: "HIDDEN" }
        });
        for (const link of row.owner.establishments) {
          await prisma.establishment.update({
            where: { id: link.establishmentId },
            data: { publicationStatus: "HIDDEN", isVisible: false, hiddenForUnpaid: true }
          });
        }
        return;
      }
      const email = row.owner.email?.trim();
      let sent = false;
      if (email) {
        try {
          sent = await mail.sendNotice({
            to: email,
            name: `${row.owner.firstName} ${row.owner.lastName}`.trim(),
            subject: "Relance d’abonnement propriétaire",
            text: "Votre abonnement n’est pas à jour. Après 3 relances restées sans effet, vos logements seront masqués. Aucun paiement n’est perçu via balaruc.fr."
          });
        } catch (error) {
          logMailFailure("subscription-reminder", error);
          sent = false;
        }
      }
      if (!sent) return;
      await prisma.ownerSubscription.update({
        where: { id: row.id },
        data: { status: "OVERDUE", reminderCount: nextCount, reminderAt: now }
      });
    });
  }
}

export function startComplianceJobs(mail: MailService): void {
  const run = () => {
    void runComplianceJobs(mail).catch((error: unknown) => {
      const detail = error instanceof Error ? error.message : "jobs impossibles";
      console.error("[compliance]", detail);
    });
  };
  run();
  setInterval(run, HOUR_MS).unref();
  setInterval(() => void isolated("file e-mails", () => mail.retryOutbox()), 5 * 60 * 1000).unref();
}
