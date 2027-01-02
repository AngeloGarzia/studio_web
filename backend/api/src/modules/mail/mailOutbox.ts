import { randomUUID } from "node:crypto";
import type { MailOutbox, Prisma } from "@prisma/client";
import { prisma } from "../../infra/db.js";
import { isValidMailAddress, type MailSender, type SendMailInput } from "../../infra/mail.js";
import { DEFAULT_PAGE, type Page } from "../../shared/pagination.js";
import { seal, sha256, unseal } from "../../shared/secretBox.js";
import { canonicalMailbox } from "../../shared/accountLinks.js";

const MIN = 60_000;
/** Délais avant chaque nouvel essai. */
const RETRY_DELAYS_MS = [5 * MIN, 15 * MIN, 60 * MIN, 180 * MIN, 360 * MIN];
const LEASE_MS = 10 * MIN;
const FAILED_RETENTION_MS = 30 * 24 * 60 * MIN;
const SENT_RETENTION_MS = 90 * 24 * 60 * MIN;
const PURPOSE = "mail-outbox";
/** Envoi réclamé par un émetteur (bail), ou anciennes lignes sans contenu. */
const HELD = "HELD";
/** Au-delà, pendant une panne SMTP, les nouveaux e-mails sont refusés. */
const MAX_QUEUED = 2000;
/** Bornes des traces d’alerte, pour ne pas noyer la file pendant une panne. */
const MAX_TRACES_PER_HOUR = 100;
const CLEARED = { text: "", html: "", toName: null, payload: null };

export type MailSendOptions = {
  /**
   * Fenêtre glissante de déduplication : le même événement déjà envoyé
   * depuis moins de dedupeMs n’est pas renvoyé. Sans elle, un événement
   * envoyé n’est jamais renvoyé.
   */
  dedupeMs?: number;
};

export function mailErrorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? "erreur");
  return raw.replace(/[^\s<>"',;:]+@[^\s<>"',;:]+/g, "[email]").trim().slice(-300);
}

export function logMailFailure(label: string, error: unknown) {
  console.error(`[mail] échec ${label} : ${mailErrorText(error)}`);
}

const inFlight = new Set<Promise<unknown>>();

export function trackDispatch(task: Promise<unknown>) {
  const safe = task.catch((e) => logMailFailure("dispatch", e));
  inFlight.add(safe);
  void safe.finally(() => inFlight.delete(safe));
}

/** Attend la fin des envois en cours, dans la limite donnée. */
export async function settleDispatches(maxMs = 2000) {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([Promise.allSettled([...inFlight]), new Promise((res) => (timer = setTimeout(res, maxMs)))]);
  clearTimeout(timer);
}

function encode(input: SendMailInput): string {
  return seal(
    PURPOSE,
    JSON.stringify({ ...input, attachments: input.attachments?.map((a) => ({ ...a, content: a.content.toString("base64") })) })
  );
}

function decode(row: MailOutbox): SendMailInput {
  if (!row.payload) {
    return { to: [{ email: row.toEmail, name: row.toName ?? undefined }], subject: row.subject, text: row.text, html: row.html };
  }
  const data = JSON.parse(unseal(PURPOSE, row.payload)) as SendMailInput & { attachments?: Array<{ content: string }> };
  return {
    ...data,
    ...(data.attachments ? { attachments: data.attachments.map((a) => ({ ...a, content: Buffer.from(String(a.content), "base64") })) } : {})
  };
}

const recipientOf = (input: SendMailInput) => (input.to[0]?.email ?? "").trim().toLowerCase();
const keyOf = (label: string, event: string | undefined, to: string) => (event ? sha256(`${label}|${event}|${to}`) : null);
const withId = (input: SendMailInput, id: string): SendMailInput => ({ ...input, messageId: `<${id}@balaruc.fr>` });
const hourBucket = () => Math.floor(Date.now() / (60 * MIN));

/**
 * Sérialise les décisions de file (plafond, déduplication, réclamation) :
 * compter puis insérer sans verrou laisserait passer les envois concurrents.
 */
async function withQueueLock<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('balaruc-mail-outbox'))`;
    return fn(tx);
  });
}

const queuedCount = (db: Prisma.TransactionClient | typeof prisma) =>
  db.mailOutbox.count({ where: { status: { in: ["PENDING", HELD] } } });

/** Trace d’alerte dédupliquée et bornée : une par identité et par heure, plafond horaire global. */
async function traceAlert(data: {
  label: string;
  toEmail: string;
  subject: string;
  lastError: string;
  idempotencyKey: string;
}) {
  await withQueueLock(async (tx) => {
    const recent = await tx.mailOutbox.count({
      where: {
        status: "FAILED",
        createdAt: { gt: new Date(Date.now() - 60 * MIN) },
        OR: [{ lastError: data.lastError }, { label: data.label, subject: data.subject }]
      }
    });
    if (recent >= MAX_TRACES_PER_HOUR) return;
    await tx.mailOutbox.createMany({
      data: [{ ...data, text: "", html: "", status: "FAILED", nextAttemptAt: new Date() }],
      skipDuplicates: true
    });
  });
}

/** Destinataire absent ou invalide : trace visible de l’admin, sans contenu, identifiée par l’événement. */
export async function alertBadRecipient(label: string, email: string | null | undefined, subject: string, event?: string) {
  const to = (email ?? "").trim().toLowerCase().slice(0, 254);
  const lastError = to ? "MAIL_INVALID_RECIPIENT" : "MAIL_MISSING_RECIPIENT";
  console.error(`[mail][alerte] ${label} : ${lastError}`);
  await traceAlert({
    label,
    toEmail: to,
    subject,
    lastError,
    idempotencyKey: keyOf(label, event, to) ?? sha256(`bad-recipient|${label}|${to}|${hourBucket()}`)
  });
}

/** E-mail perdu avant mise en file : trace identifiée, dédupliquée par heure. */
export async function alertLostMail(label: string, error: unknown, event?: string, to?: string) {
  const lastError = mailErrorText(error) || "erreur";
  await traceAlert({
    label,
    toEmail: (to ?? "").trim().toLowerCase().slice(0, 254),
    subject: label,
    lastError,
    idempotencyKey: sha256(`lost|${label}|${event ?? ""}|${(to ?? "").trim().toLowerCase()}|${lastError}|${hourBucket()}`)
  });
}

/** Refus file pleine : trace identifiée label + événement + destinataire, dédupliquée par heure. */
async function traceQueueFull(label: string, event: string | undefined, rawTo: string) {
  // Destinataire canonisé : les alias +tag d’une même boîte partagent la trace.
  const to = rawTo ? canonicalMailbox(rawTo) : rawTo;
  console.error(`[mail][alerte] MAIL_QUEUE_FULL ${label}`);
  await traceAlert({
    label,
    toEmail: to,
    subject: "File d’e-mails pleine : de nouveaux e-mails ont été refusés",
    lastError: "MAIL_QUEUE_FULL",
    idempotencyKey: sha256(`queue-full|${label}|${event ?? ""}|${to}|${hourBucket()}`)
  }).catch((e) => logMailFailure("queue-full-trace", e));
}

class QueueFull extends Error {
  constructor(readonly refused: Array<{ label: string; event?: string; to: string }>) {
    super("MAIL_QUEUE_FULL");
  }
}

/**
 * Pré-contrôle avant tout effet de bord (création de compte, rotation de
 * lien, émission de code) : refuse si la file est déjà pleine.
 */
export async function assertMailQueueRoom(label = "queue", event?: string, to = ""): Promise<void> {
  if ((await queuedCount(prisma)) < MAX_QUEUED) return;
  await traceQueueFull(label, event, to);
  throw new Error("MAIL_QUEUE_FULL");
}

async function markSent(row: { id: string; idempotencyKey: string | null }) {
  // L’e-mail est parti : un échec d’écriture ne doit pas le faire passer pour perdu.
  try {
    if (row.idempotencyKey) {
      const now = new Date();
      await prisma.mailSent.upsert({
        where: { key: row.idempotencyKey },
        create: { key: row.idempotencyKey, sentAt: now },
        update: { sentAt: now }
      });
    }
    await prisma.mailOutbox.deleteMany({ where: { id: row.id } });
  } catch (e) {
    console.error(`[mail][alerte] envoi non acquitté (${row.id}) : ${mailErrorText(e)}`);
  }
}

type Queued = { row: { id: string; idempotencyKey: string | null }; input: SendMailInput };
type Prepared = { input: SendMailInput; to: string; event?: string; idempotencyKey: string | null };

/** Vrai si l’événement a déjà été envoyé dans la fenêtre de déduplication. */
const alreadySent = (sentAt: Date | undefined, dedupeMs: number | undefined, now: number) =>
  sentAt !== undefined && (dedupeMs === undefined || sentAt.getTime() > now - dedupeMs);

/**
 * Écrit toutes les lignes du lot avant tout envoi, dans une seule
 * transaction sous verrou : le lot tient entièrement ou pas du tout.
 * Null par destinataire déjà traité ou invalide (premier invalide signalé).
 */
async function enqueueBatch(
  sender: MailSender,
  label: string,
  inputs: SendMailInput[],
  events: Array<string | undefined>,
  opts: MailSendOptions
): Promise<{ queued: Queued[]; firstInvalid: boolean }> {
  const prepared: Prepared[] = [];
  const seen = new Set<string>();
  let firstInvalid = false;
  for (const [i, input] of inputs.entries()) {
    const to = recipientOf(input);
    if (!isValidMailAddress(to)) {
      await alertBadRecipient(label, to, input.subject, events[i]);
      if (i === 0) {
        firstInvalid = true;
        break;
      }
      continue;
    }
    const idempotencyKey = keyOf(label, events[i], to);
    if (idempotencyKey) {
      if (seen.has(idempotencyKey)) continue;
      seen.add(idempotencyKey);
    }
    prepared.push({ input, to, event: events[i], idempotencyKey });
  }
  if (firstInvalid || prepared.length === 0) return { queued: [], firstInvalid };

  const now = Date.now();
  try {
    const queued = await withQueueLock(async (tx) => {
      const fresh: Prepared[] = [];
      const revive: Array<{ id: string; item: Prepared }> = [];
      for (const item of prepared) {
        if (item.idempotencyKey) {
          const sent = await tx.mailSent.findUnique({ where: { key: item.idempotencyKey }, select: { sentAt: true } });
          if (alreadySent(sent?.sentAt, opts.dedupeMs, now)) {
            // Doublon encore en file alors que l’envoi récent est prouvé : supprimé.
            await tx.mailOutbox.deleteMany({ where: { idempotencyKey: item.idempotencyKey, status: "PENDING" } });
            continue;
          }
          const existing = await tx.mailOutbox.findUnique({
            where: { idempotencyKey: item.idempotencyKey },
            select: { id: true, status: true }
          });
          if (existing) {
            // FAILED sous fenêtre glissante : renvoi autorisé, la ligne revit.
            if (existing.status === "FAILED" && opts.dedupeMs !== undefined) revive.push({ id: existing.id, item });
            continue;
          }
        }
        fresh.push(item);
      }
      const needed = fresh.length + revive.length;
      if (needed > 0 && (await queuedCount(tx)) + needed > MAX_QUEUED) {
        throw new QueueFull([...fresh, ...revive.map((r) => r.item)].map((item) => ({ label, event: item.event, to: item.to })));
      }
      const rows: Queued[] = [];
      for (const { id, item } of revive) {
        const claimed = await tx.mailOutbox.updateMany({
          where: { id, status: "FAILED" },
          data: {
            label,
            toEmail: item.to,
            subject: item.input.subject,
            text: "",
            html: "",
            payload: encode(item.input),
            status: "PENDING",
            attempts: 1,
            lastError: sender.enabled ? "" : "MAIL_DISABLED",
            nextAttemptAt: new Date(now + (sender.enabled ? LEASE_MS : 0)),
            createdAt: new Date(now)
          }
        });
        if (claimed.count === 1) rows.push({ row: { id, idempotencyKey: item.idempotencyKey }, input: item.input });
      }
      if (fresh.length) {
        const data = fresh.map((item) => ({
          id: randomUUID(),
          label,
          toEmail: item.to,
          subject: item.input.subject,
          text: "",
          html: "",
          payload: encode(item.input),
          idempotencyKey: item.idempotencyKey,
          lastError: sender.enabled ? "" : "MAIL_DISABLED",
          nextAttemptAt: new Date(now + (sender.enabled ? LEASE_MS : 0))
        }));
        await tx.mailOutbox.createMany({ data });
        data.forEach((row, i) => rows.push({ row: { id: row.id, idempotencyKey: row.idempotencyKey }, input: fresh[i]!.input }));
      }
      return rows;
    });
    return { queued, firstInvalid };
  } catch (e) {
    if (e instanceof QueueFull) {
      for (const refused of e.refused) await traceQueueFull(refused.label, refused.event, refused.to);
      throw new Error("MAIL_QUEUE_FULL", { cause: e });
    }
    console.error(`[mail][alerte] ${label} : file indisponible avant envoi : ${mailErrorText(e)}`);
    throw e;
  }
}

async function deliver(sender: MailSender, label: string, { row, input }: Queued) {
  if (!sender.enabled) {
    console.warn(`[mail] ${label} en attente : SMTP désactivé`);
    return;
  }
  try {
    await sender.send(withId(input, row.idempotencyKey ?? row.id));
  } catch (error) {
    logMailFailure(label, error);
    await prisma.mailOutbox
      .updateMany({ where: { id: row.id }, data: { lastError: mailErrorText(error) || "erreur", nextAttemptAt: new Date(Date.now() + RETRY_DELAYS_MS[0]!) } })
      .catch((e) => logMailFailure(label, e));
    return;
  }
  await markSent(row);
}

/** La ligne existe avant le premier envoi : un arrêt brutal laisse la reprise la renvoyer. */
export async function sendWithOutbox(sender: MailSender, label: string, input: SendMailInput, event?: string, opts: MailSendOptions = {}) {
  const { queued } = await enqueueBatch(sender, label, [input], [event], opts);
  for (const item of queued) await deliver(sender, label, item);
}

/**
 * Envoi demandé par un utilisateur : accepté dès que tous les messages sont en file.
 * Le premier message porte le destinataire principal, qui doit être valide.
 * Un événement par message est accepté (empreinte par destinataire).
 */
export async function sendDirect(
  sender: MailSender,
  label: string,
  inputs: SendMailInput[],
  event?: string | Array<string | undefined>,
  opts: MailSendOptions = {}
) {
  const events = Array.isArray(event) ? event : inputs.map(() => event);
  const { queued, firstInvalid } = await enqueueBatch(sender, label, inputs, events, opts);
  if (firstInvalid) throw new Error("MAIL_INVALID_RECIPIENT");
  for (const item of queued) await deliver(sender, label, item);
}

/**
 * Envoi dont l’appelant attend la confirmation (relances, codes).
 * Vrai si parti, maintenant ou auparavant. La ligne est réclamée en HELD
 * sous bail (CAS) avant l’envoi : un concurrent repart avec faux, sans
 * renvoyer, et la reprise ne touche la ligne qu’après expiration du bail.
 */
export async function sendConfirmed(
  sender: MailSender,
  label: string,
  input: SendMailInput,
  event?: string,
  opts: MailSendOptions = {}
): Promise<boolean> {
  const to = recipientOf(input);
  if (!isValidMailAddress(to)) {
    await alertBadRecipient(label, to, input.subject, event);
    return false;
  }
  const idempotencyKey = keyOf(label, event, to);
  const now = Date.now();
  const leaseUntil = new Date(now + LEASE_MS);
  type Claim = { kind: "sent" | "busy" } | { kind: "claimed"; row: { id: string; idempotencyKey: string | null } };
  let claim: Claim;
  try {
    claim = await withQueueLock(async (tx): Promise<Claim> => {
      if (idempotencyKey) {
        const sent = await tx.mailSent.findUnique({ where: { key: idempotencyKey }, select: { sentAt: true } });
        if (alreadySent(sent?.sentAt, opts.dedupeMs, now)) {
          await tx.mailOutbox.deleteMany({ where: { idempotencyKey, status: "PENDING" } });
          return { kind: "sent" };
        }
        const existing = await tx.mailOutbox.findUnique({
          where: { idempotencyKey },
          select: { id: true, status: true, nextAttemptAt: true }
        });
        if (existing) {
          const claimable =
            existing.status === "PENDING" ||
            existing.status === "FAILED" ||
            (existing.status === HELD && existing.nextAttemptAt.getTime() <= now);
          if (!claimable) return { kind: "busy" };
          if (existing.status === "FAILED" && (await queuedCount(tx)) >= MAX_QUEUED) {
            throw new QueueFull([{ label, event, to }]);
          }
          const claimed = await tx.mailOutbox.updateMany({
            where: { id: existing.id, status: existing.status, nextAttemptAt: existing.nextAttemptAt },
            data: {
              label,
              toEmail: to,
              subject: input.subject,
              text: "",
              html: "",
              payload: encode(input),
              status: HELD,
              attempts: { increment: 1 },
              lastError: sender.enabled ? "" : "MAIL_DISABLED",
              nextAttemptAt: leaseUntil,
              createdAt: new Date(now)
            }
          });
          return claimed.count === 1 ? { kind: "claimed", row: { id: existing.id, idempotencyKey } } : { kind: "busy" };
        }
      }
      if ((await queuedCount(tx)) >= MAX_QUEUED) throw new QueueFull([{ label, event, to }]);
      const row = await tx.mailOutbox.create({
        data: {
          id: randomUUID(),
          label,
          toEmail: to,
          subject: input.subject,
          text: "",
          html: "",
          payload: encode(input),
          status: HELD,
          idempotencyKey,
          lastError: sender.enabled ? "" : "MAIL_DISABLED",
          nextAttemptAt: leaseUntil
        },
        select: { id: true, idempotencyKey: true }
      });
      return { kind: "claimed", row };
    });
  } catch (e) {
    if (e instanceof QueueFull) {
      for (const refused of e.refused) await traceQueueFull(refused.label, refused.event, refused.to);
      throw new Error("MAIL_QUEUE_FULL", { cause: e });
    }
    throw e;
  }
  if (claim.kind === "sent") return true;
  if (claim.kind !== "claimed") return false;
  const row = claim.row;
  // Un code à usage unique (sans événement) n’a plus de sens plus tard :
  // l’appelant signale l’échec et le contenu est effacé.
  const failed = (lastError: string) =>
    prisma.mailOutbox.updateMany({
      where: { id: row.id, status: HELD },
      data: idempotencyKey
        ? { status: "PENDING", lastError, nextAttemptAt: new Date(Date.now() + RETRY_DELAYS_MS[0]!) }
        : { lastError, status: "FAILED", ...CLEARED }
    });
  if (!sender.enabled) {
    await failed("MAIL_DISABLED").catch(() => {});
    return false;
  }
  try {
    await sender.send(withId(input, idempotencyKey ?? row.id));
  } catch (error) {
    await failed(mailErrorText(error) || "erreur").catch(() => {});
    throw error;
  }
  await markSent(row);
  return true;
}

export async function retryQueuedMails(sender: MailSender, now = new Date()) {
  await prisma.mailOutbox.deleteMany({
    where: { status: { in: ["FAILED", HELD] }, createdAt: { lt: new Date(now.getTime() - FAILED_RETENTION_MS) } }
  });
  await prisma.mailSent.deleteMany({ where: { sentAt: { lt: new Date(now.getTime() - SENT_RETENTION_MS) } } });
  // Lignes héritées en clair : chiffrées même SMTP coupé.
  const legacy = await prisma.mailOutbox.findMany({ where: { status: "PENDING", payload: null }, take: 50 });
  for (const row of legacy) {
    await prisma.mailOutbox.updateMany({ where: { id: row.id }, data: { ...CLEARED, payload: encode(decode(row)) } });
  }
  // Code à usage unique interrompu (crash pendant l’envoi) : contenu effacé
  // dès le bail expiré, même SMTP coupé — il ne doit pas dormir 30 jours.
  await prisma.mailOutbox.updateMany({
    where: { status: HELD, idempotencyKey: null, nextAttemptAt: { lte: now } },
    data: { status: "FAILED", lastError: "MAIL_INTERRUPTED", ...CLEARED }
  });
  if (!sender.enabled) return;
  const due = await prisma.mailOutbox.findMany({
    where: {
      OR: [
        { status: "PENDING", nextAttemptAt: { lte: now } },
        { status: HELD, idempotencyKey: { not: null }, nextAttemptAt: { lte: now } }
      ]
    },
    orderBy: { nextAttemptAt: "asc" },
    take: 50
  });
  for (const row of due) {
    const claimed = await prisma.mailOutbox.updateMany({
      where: { id: row.id, status: row.status, nextAttemptAt: row.nextAttemptAt },
      data: { status: HELD, nextAttemptAt: new Date(now.getTime() + LEASE_MS) }
    });
    if (claimed.count === 0) continue;
    if (row.idempotencyKey) {
      const sent = await prisma.mailSent.findUnique({ where: { key: row.idempotencyKey }, select: { sentAt: true } });
      // Ligne créée après le dernier envoi prouvé : renvoi volontaire (fenêtre glissante).
      if (sent && row.createdAt.getTime() <= sent.sentAt.getTime()) {
        await markSent(row);
        continue;
      }
    }
    try {
      await sender.send(withId(decode(row), row.idempotencyKey ?? row.id));
    } catch (error) {
      const attempts = row.attempts + 1;
      const delay = RETRY_DELAYS_MS[attempts - 1];
      logMailFailure(`${row.label} (essai ${attempts})`, error);
      if (delay === undefined) {
        console.error(`[mail][alerte] ${row.label} abandonné après ${attempts} essais (${row.id})`);
        await prisma.mailOutbox.updateMany({
          where: { id: row.id, status: HELD },
          data: { status: "FAILED", attempts, lastError: mailErrorText(error) || "erreur", ...CLEARED }
        });
      } else {
        await prisma.mailOutbox.updateMany({
          where: { id: row.id, status: HELD },
          data: { status: "PENDING", attempts, lastError: mailErrorText(error) || "erreur", nextAttemptAt: new Date(now.getTime() + delay) }
        });
      }
      continue;
    }
    await markSent(row);
  }
}

/** Échecs définitifs, envois en attente de reprise et envois interrompus. */
export function listMailFailures(page: Page = DEFAULT_PAGE) {
  return prisma.mailOutbox.findMany({
    where: { OR: [{ status: "FAILED" }, { lastError: { not: "" } }, { nextAttemptAt: { lte: new Date(Date.now() - LEASE_MS) } }] },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    ...page,
    select: { id: true, label: true, toEmail: true, subject: true, status: true, attempts: true, lastError: true, createdAt: true }
  });
}
