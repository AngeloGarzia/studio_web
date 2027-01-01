import { prisma } from "../../infra/db.js";
import {
  BOOKING_REMIND_BEFORE_MS,
  CALENDAR_STALE_MS,
  REMINDER_GAP_MS,
  REMINDERS_BEFORE_HIDE
} from "../../shared/publicCatalog.js";
import type { MailService } from "../mail/mail.service.js";
import { parseUiLocale } from "../../shared/uiLocale.js";
import { mailCopy } from "../mail/mailCopy.js";

const HOUR_MS = 60 * 60 * 1000;

export async function runComplianceJobs(mail: MailService, now = new Date()): Promise<void> {
  await expireBookings(mail, now);
  await remindCalendars(mail, now);
  await remindSubscriptions(mail, now);
}

async function expireBookings(mail: MailService, now: Date) {
  const pending = await prisma.booking.findMany({
    where: { status: "PENDING", respondBy: { not: null } },
    include: { user: true, establishment: { include: { owners: { include: { owner: true } } } } }
  });
  for (const booking of pending) {
    if (!booking.respondBy) continue;
    const remindAt = new Date(booking.respondBy.getTime() - BOOKING_REMIND_BEFORE_MS);
    if (!booking.reminderSentAt && now.getTime() >= remindAt.getTime() && now.getTime() < booking.respondBy.getTime()) {
      await prisma.booking.update({ where: { id: booking.id }, data: { reminderSentAt: now } });
      for (const link of booking.establishment.owners) {
        const email = link.owner.email?.trim();
        if (!email) continue;
        mail.notifyNotice({
          to: email,
          name: `${link.owner.firstName} ${link.owner.lastName}`.trim(),
          subject: "Rappel : une demande de réservation attend votre réponse",
          text: "Une demande de réservation expire dans moins de 6 heures si vous n’y répondez pas."
        });
      }
    }
    if (now.getTime() >= booking.respondBy.getTime()) {
      const expired = await prisma.booking.updateMany({
        where: { id: booking.id, status: "PENDING" },
        data: { status: "EXPIRED" }
      });
      if (expired.count === 0) continue;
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
  }
}

async function sendOwnerReminders(
  mail: MailService,
  owners: Array<{ owner: { email: string | null; firstName: string; lastName: string } }>,
  subject: string,
  text: string
): Promise<boolean> {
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
    } catch {
      /* l’échec d’un destinataire n’empêche pas de compter un envoi réussi */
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
    const updatedAt = lodging.calendarUpdatedAt ?? lodging.updatedAt;
    if (now.getTime() - updatedAt.getTime() < CALENDAR_STALE_MS) {
      if (lodging.calendarReminderCount > 0) {
        await prisma.establishment.update({
          where: { id: lodging.id },
          data: { calendarReminderCount: 0, calendarReminderAt: null }
        });
      }
      continue;
    }
    const last = lodging.calendarReminderAt;
    if (last && now.getTime() - last.getTime() < REMINDER_GAP_MS) continue;
    if (lodging.calendarReminderCount >= REMINDERS_BEFORE_HIDE) {
      await prisma.establishment.update({
        where: { id: lodging.id },
        data: { publicationStatus: "HIDDEN", isVisible: false }
      });
      continue;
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
    if (!sent) continue;
    await prisma.establishment.update({
      where: { id: lodging.id },
      data: { calendarReminderCount: nextCount, calendarReminderAt: now }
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
    if (row.status === "PAID" || row.status === "FREE") continue;
    const last = row.reminderAt;
    if (last && now.getTime() - last.getTime() < REMINDER_GAP_MS) continue;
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
      continue;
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
      } catch {
        sent = false;
      }
    }
    if (!sent) continue;
    await prisma.ownerSubscription.update({
      where: { id: row.id },
      data: { status: "OVERDUE", reminderCount: nextCount, reminderAt: now }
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
}
