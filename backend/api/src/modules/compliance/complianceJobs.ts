import { isValidMailAddress } from "../../infra/mail.js";
import { hideRestorable, subscriptionTerms, initialSubscriptionStatus, LAST_FREE_YEAR, subscriptionYear, subscriptionYearsToPrepare, UNPAID_OWNER } from "../../shared/subscription.js";
import { randomUUID } from "node:crypto";
import { prisma } from "../../infra/db.js";
import {
  BOOKING_REMIND_BEFORE_MS,
  CALENDAR_STALE_MS,
  REMINDER_GAP_MS,
  REMINDERS_BEFORE_HIDE
} from "../../shared/publicCatalog.js";
import { alertHeldFeeds } from "../ical/ical.service.js";
import type { MailService } from "../mail/mail.service.js";
import { logMailFailure, mailErrorText } from "../mail/mailOutbox.js";
import { parseUiLocale } from "../../shared/uiLocale.js";
import { mailCopy } from "../mail/mailCopy.js";

const HOUR_MS = 60 * 60 * 1000;
const LOCK_NAME = "compliance";
const LOCK_MS = 30 * 60 * 1000;
const LOCK_RENEW_MS = 5 * 60 * 1000;
let renewLock: () => Promise<void> = async () => {};

type OwnerLink = { owner: { id: string; email: string | null; firstName: string; lastName: string } };

async function isolated(label: string, fn: () => Promise<unknown>) {
  await renewLock();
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
  let lost = false;
  const renew = async () => {
    const { count } = await prisma.jobLock
      .updateMany({ where: { name: LOCK_NAME, holder }, data: { lockedUntil: new Date(Date.now() + LOCK_MS) } })
      .catch(() => ({ count: 1 }));
    if (count === 0) lost = true;
  };
  const timer = setInterval(() => void renew(), LOCK_RENEW_MS);
  timer.unref?.();
  renewLock = async () => {
    await renew();
    if (lost) throw new Error("LOCK_LOST");
  };
  try {
    await isolated("codes e-mail", () => prisma.emailProof.deleteMany({ where: { windowStart: { lt: new Date(now.getTime() - HOUR_MS) } } }));
    await isolated("invités auto-inscrits", () => purgeStaleSelfRegistered(now));
    await isolated("quotas e-mail", () => prisma.authMailQuota.deleteMany({ where: { windowStart: { lt: new Date(now.getTime() - HOUR_MS) } } }));
    await isolated("réservations", () => expireBookings(mail, now));
    // Suspensions iCal : rappel hebdomadaire sans fetch, avant le gel P2 de remindCalendars.
    await isolated("suspensions iCal", () => alertHeldFeeds(mail, now));
    await isolated("calendriers", () => remindCalendars(mail, now));
    await isolated("préparation abonnements", () => prepareSubscriptions(now));
    await isolated("abonnements", () => remindSubscriptions(mail, now));
  } catch (error) {
    if (!(error instanceof Error && error.message === "LOCK_LOST")) throw error;
    console.error("[compliance] verrou perdu, exécution interrompue");
  } finally {
    clearInterval(timer);
    renewLock = async () => {};
    await prisma.jobLock.updateMany({ where: { name: LOCK_NAME, holder }, data: { lockedUntil: new Date(0) } });
  }
}

const reachable = (owners: OwnerLink[]) => owners.some((link) => isValidMailAddress(link.owner.email?.trim() ?? ""));

const SELF_REGISTERED_RETENTION_MS = 30 * 24 * HOUR_MS;

/**
 * Comptes invités ouverts par une inscription anonyme, jamais activés et
 * sans aucune trace : purgés après 30 jours. Tout compte ayant une
 * réservation, un message ou un rôle est conservé.
 */
async function purgeStaleSelfRegistered(now: Date) {
  const stale = {
    selfRegistered: true,
    isGuest: true,
    createdAt: { lt: new Date(now.getTime() - SELF_REGISTERED_RETENTION_MS) },
    bookings: { none: {} },
    messages: { none: {} },
    conversation: { none: {} },
    memberships: { none: {} },
    ownerProfile: null,
    tenantProfile: null,
    reviews: { none: {} },
    reportsMade: { none: {} },
    reportsReceived: { none: {} }
  } as const;
  const rows = await prisma.user.findMany({ where: stale, select: { id: true }, take: 500 });
  if (rows.length) await prisma.user.deleteMany({ where: { ...stale, id: { in: rows.map((r) => r.id) } } });
}

/** Aucun propriétaire joignable : l’admin est prévenu une fois par clé, mémorisée seulement après envoi confirmé. */
async function alertUnreachable(mail: MailService, key: string, text: string, event = key): Promise<boolean> {
  console.warn(`[compliance] propriétaire injoignable ${key}`);
  if (await prisma.jobAlert.findUnique({ where: { key } })) return true;
  let sent = false;
  try {
    sent = await mail.sendAdminNotice("Propriétaire injoignable par e-mail", text, event);
  } catch (error) {
    logMailFailure("admin-unreachable", error);
  }
  if (sent) await prisma.jobAlert.createMany({ data: [{ key }], skipDuplicates: true });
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
        const sent = await sendOwnerReminders(
          mail,
          owners,
          "Rappel : une demande de réservation attend votre réponse",
          "Une demande de réservation expire dans moins de 6 heures si vous n’y répondez pas.",
          `booking-reminder:${booking.id}`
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
            locale,
            event: `expired:${booking.id}`
          });
        }
      }
    });
  }
}

/**
 * Vrai quand tous les propriétaires joignables ont reçu l’avis et que
 * chaque copropriétaire injoignable a été signalé à l’admin (alerte
 * confirmée, identifiée par propriétaire). Le compteur de l’appelant
 * n’avance que dans ce cas ; l’idempotence épargne ceux déjà servis.
 */
async function sendOwnerReminders(mail: MailService, owners: OwnerLink[], subject: string, text: string, event: string): Promise<boolean> {
  if (owners.length === 0) return false;
  let ok = true;
  for (const link of owners) {
    const email = link.owner.email?.trim();
    if (!email || !isValidMailAddress(email)) {
      const who = `${link.owner.firstName} ${link.owner.lastName}`.trim();
      const alerted = await alertUnreachable(
        mail,
        `${event}:noemail:${link.owner.id}`,
        `Un propriétaire (${who || link.owner.id}) n’a pas d’adresse e-mail valide et n’a pas reçu l’avis « ${subject} ». ${text}`
      );
      if (!alerted) ok = false;
      continue;
    }
    try {
      const sent = await mail.sendNotice({
        to: email,
        name: `${link.owner.firstName} ${link.owner.lastName}`.trim(),
        subject,
        text,
        event
      });
      if (!sent) ok = false;
    } catch (error) {
      ok = false;
      logMailFailure("reminder", error);
    }
  }
  return ok;
}

async function remindCalendars(mail: MailService, now: Date) {
  const lodgings = await prisma.establishment.findMany({
    where: { publicationStatus: "PUBLISHED" },
    include: { owners: { include: { owner: true } }, icalFeeds: { where: { heldSince: { not: null } }, select: { id: true }, take: 1 } }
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
      // Une suspension iCal est déjà signalée chaque semaine : P2 attend sa résolution.
      if (lodging.icalFeeds.length) return;
      const last = lodging.calendarReminderAt;
      const marker = (d: Date) => `calendar-noemail:${lodging.id}:${d.getTime()}`;
      const unreachable = !reachable(lodging.owners);
      if (unreachable && !(last && lodging.calendarReminderCount > 0 && (await prisma.jobAlert.findUnique({ where: { key: marker(last) } })))) {
        // Décision du 2 janvier 2027 : l’alerte admin confirmée vaut avis initial et lance le compteur.
        const alerted = await alertUnreachable(
          mail,
          marker(now),
          `Le calendrier de « ${lodging.name} » n’est plus à jour et aucun propriétaire n’a d’adresse e-mail. Sans mise à jour, le logement sera masqué après 3 échéances de 48 heures, puis 48 heures supplémentaires.`,
          `calendar-noemail:${lodging.id}:${updatedAt.getTime()}`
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
          : `Le calendrier de « ${lodging.name} » n’est toujours pas à jour. Après l’avis initial et 3 relances restées sans effet, le logement sera masqué.`,
        `calendar:${lodging.id}:${updatedAt.getTime()}:${nextCount}`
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
  const terms = subscriptionTerms();
  if (!terms) {
    console.warn("[compliance] relances d’abonnement en sommeil : montant ou moyen de règlement non défini");
    await hideRestorable(prisma, { owners: { some: UNPAID_OWNER } }, "unpaid");
    return;
  }
  const amount = `${(terms.amountCents / 100).toFixed(2).replace(".", ",")} €`;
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
      const marker = (d: Date) => `subscription-noemail:${row.id}:${d.getTime()}`;
      const unreachable = !reachable([{ owner: row.owner }]);
      // Un paiement enregistré entre-temps l’emporte.
      const unchanged = { id: row.id, status: row.status, reminderCount: row.reminderCount };
      if (unreachable && !(last && row.reminderCount > 0 && (await prisma.jobAlert.findUnique({ where: { key: marker(last) } })))) {
        // Même règle que P2 : l’alerte admin confirmée vaut avis initial.
        const who = `${row.owner.firstName} ${row.owner.lastName}`.trim();
        const alerted = await alertUnreachable(
          mail,
          marker(now),
          `L’abonnement ${row.year} de ${who} (${amount}) n’est pas réglé et ce propriétaire n’a pas d’adresse e-mail valide. Sans règlement, ses logements seront masqués après 3 échéances de 48 heures, puis 48 heures supplémentaires.`,
          `subscription-noemail:${row.id}:${last?.getTime() ?? 0}`
        );
        if (alerted) await prisma.ownerSubscription.updateMany({ where: unchanged, data: { status: "OVERDUE", reminderCount: 1, reminderAt: now } });
        return;
      }
      if (last && now.getTime() - last.getTime() < REMINDER_GAP_MS) return;
      if (row.reminderCount >= REMINDERS_BEFORE_HIDE) {
        await prisma.$transaction(async (tx) => {
          const { count } = await tx.ownerSubscription.updateMany({ where: unchanged, data: { status: "HIDDEN" } });
          if (count > 0) await hideRestorable(tx, { owners: { some: { ownerId: row.ownerId } } }, "unpaid");
        });
        return;
      }
      const nextCount = row.reminderCount + 1;
      if (unreachable) {
        await prisma.$transaction([
          prisma.jobAlert.createMany({ data: [{ key: marker(now) }], skipDuplicates: true }),
          prisma.ownerSubscription.updateMany({ where: unchanged, data: { status: "OVERDUE", reminderCount: nextCount, reminderAt: now } })
        ]);
        return;
      }
      const sent = await sendOwnerReminders(
        mail,
        [{ owner: row.owner }],
        nextCount === 1 ? `Abonnement ${row.year} à régler` : `Relance ${nextCount - 1} : abonnement ${row.year} impayé`,
        `Votre abonnement propriétaire ${row.year} de ${amount} n’est pas réglé.\nMoyen de règlement : ${terms.paymentMethod}\nAprès l’avis initial et 3 relances restées sans effet, vos logements seront masqués.`,
        `subscription:${row.id}:${nextCount}`
      );
      if (!sent) return;
      await prisma.ownerSubscription.updateMany({
        where: unchanged,
        data: { status: "OVERDUE", reminderCount: nextCount, reminderAt: now }
      });
    });
  }
  // Bien remis en ligne alors qu’un impayé court toujours.
  await hideRestorable(prisma, { owners: { some: UNPAID_OWNER } }, "unpaid");
}

const NO_VERIFIED_OWNER = { owners: { none: { owner: { identityVerifiedAt: { not: null } } } } };
const BATCH = 200;

/** P1 sans exception pour l’existant : tout bien public sans propriétaire vérifié est masqué. */
export async function enforceVerifiedOwners(mail: MailService): Promise<void> {
  const stamp = Date.now();
  for (;;) {
    const rows = await prisma.establishment.findMany({
      where: { archivedAt: null, publicationStatus: { in: [...PUBLIC_STATUSES] }, ...NO_VERIFIED_OWNER },
      select: { id: true, name: true, owners: { select: { ownerId: true, owner: { select: { email: true, firstName: true, lastName: true, user: { select: { email: true } } } } } } },
      orderBy: { id: "asc" },
      take: BATCH
    });
    if (!rows.length) return;
    const ids = rows.map((l) => l.id);
    await prisma.$transaction((tx) => hideRestorable(tx, { id: { in: ids }, ...NO_VERIFIED_OWNER }, "identity"));
    const hidden = new Set(
      (await prisma.establishment.findMany({ where: { id: { in: ids }, identityRestoreStatus: { not: null } }, select: { id: true }, take: BATCH })).map((l) => l.id)
    );
    for (const lodging of rows) {
      if (!hidden.has(lodging.id)) continue;
      for (const { owner, ownerId } of lodging.owners) {
        mail.notifyNotice({
          to: owner.email?.trim() || owner.user?.email || "",
          name: `${owner.firstName} ${owner.lastName}`.trim(),
          subject: "Votre logement est masqué en attendant la vérification de votre identité",
          text: `Le logement « ${lodging.name} » n’apparaît plus sur balaruc.fr, car l’identité de son propriétaire n’a pas encore été vérifiée. Contactez l’administrateur pour la faire vérifier : le logement sera alors remis en ligne.`,
          event: `identity:${lodging.id}:${ownerId}:${stamp}`
        });
      }
    }
    if (rows.length < BATCH) return;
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
