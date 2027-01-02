import { randomUUID } from "node:crypto";
import type { MailOutbox } from "@prisma/client";
import { prisma } from "../../infra/db.js";
import { isValidMailAddress, type MailSender, type SendMailInput } from "../../infra/mail.js";
import { DEFAULT_PAGE, type Page } from "../../shared/pagination.js";
import { seal, sha256, unseal } from "../../shared/secretBox.js";

const MIN = 60_000;
/** Délais avant chaque nouvel essai. */
const RETRY_DELAYS_MS = [5 * MIN, 15 * MIN, 60 * MIN, 180 * MIN, 360 * MIN];
const LEASE_MS = 10 * MIN;
const FAILED_RETENTION_MS = 30 * 24 * 60 * MIN;
const SENT_RETENTION_MS = 90 * 24 * 60 * MIN;
const PURPOSE = "mail-outbox";
/** Anciennes lignes sans contenu, et codes à usage unique pendant leur unique essai. */
const HELD = "HELD";
/** Au-delà, pendant une panne SMTP, les nouveaux e-mails sont refusés. */
const MAX_QUEUED = 2000;
const CLEARED = { text: "", html: "", toName: null, payload: null };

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
const isUnique = (e: unknown) => (e as { code?: string } | null)?.code === "P2002";

/** Destinataire absent ou invalide : trace visible de l’admin, sans contenu. */
export async function alertBadRecipient(label: string, email: string | null | undefined, subject: string, event?: string) {
  const to = (email ?? "").trim().toLowerCase().slice(0, 254);
  const lastError = to ? "MAIL_INVALID_RECIPIENT" : "MAIL_MISSING_RECIPIENT";
  console.error(`[mail][alerte] ${label} : ${lastError}`);
  await prisma.mailOutbox.createMany({
    data: [{ label, toEmail: to, subject, text: "", html: "", status: "FAILED", lastError, nextAttemptAt: new Date(), idempotencyKey: keyOf(label, event, to) }],
    skipDuplicates: true
  });
}

export async function alertLostMail(label: string, error: unknown) {
  await prisma.mailOutbox.create({
    data: { label, toEmail: "", subject: label, text: "", html: "", status: "FAILED", lastError: mailErrorText(error) || "erreur", nextAttemptAt: new Date() }
  });
}

async function assertQueueRoom() {
  if ((await prisma.mailOutbox.count({ where: { status: { in: ["PENDING", HELD] } } })) < MAX_QUEUED) return;
  console.error("[mail][alerte] MAIL_QUEUE_FULL");
  await prisma.mailOutbox.createMany({
    data: [{ label: "queue", toEmail: "", subject: "File d’e-mails pleine : de nouveaux e-mails ont été refusés", text: "", html: "", status: "FAILED", lastError: "MAIL_QUEUE_FULL", nextAttemptAt: new Date(), idempotencyKey: sha256(`queue-full|${Math.floor(Date.now() / (60 * MIN))}`) }],
    skipDuplicates: true
  });
  throw new Error("MAIL_QUEUE_FULL");
}

async function markSent(row: { id: string; idempotencyKey: string | null }) {
  // L’e-mail est parti : un échec d’écriture ne doit pas le faire passer pour perdu.
  try {
    if (row.idempotencyKey) await prisma.mailSent.createMany({ data: [{ key: row.idempotencyKey }], skipDuplicates: true });
    await prisma.mailOutbox.deleteMany({ where: { id: row.id } });
  } catch (e) {
    console.error(`[mail][alerte] envoi non acquitté (${row.id}) : ${mailErrorText(e)}`);
  }
}

type Queued = { row: { id: string; idempotencyKey: string | null }; input: SendMailInput };

/** Écrit la ligne avant tout envoi. Null si l’événement est déjà traité ou le destinataire invalide. */
async function enqueue(sender: MailSender, label: string, input: SendMailInput, event?: string): Promise<Queued | "invalid" | null> {
  const to = recipientOf(input);
  if (!isValidMailAddress(to)) {
    await alertBadRecipient(label, to, input.subject, event);
    return "invalid";
  }
  const idempotencyKey = keyOf(label, event, to);
  if (idempotencyKey && (await prisma.mailSent.findUnique({ where: { key: idempotencyKey } }))) return null;
  if (idempotencyKey && (await prisma.mailOutbox.findUnique({ where: { idempotencyKey }, select: { id: true } }))) return null;
  await assertQueueRoom();
  try {
    const row = await prisma.mailOutbox.create({
      data: {
        id: randomUUID(),
        label,
        toEmail: to,
        subject: input.subject,
        text: "",
        html: "",
        payload: encode(input),
        idempotencyKey,
        lastError: sender.enabled ? "" : "MAIL_DISABLED",
        nextAttemptAt: new Date(Date.now() + (sender.enabled ? LEASE_MS : 0))
      },
      select: { id: true, idempotencyKey: true }
    });
    return { row, input };
  } catch (e) {
    if (idempotencyKey && isUnique(e)) return null;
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
export async function sendWithOutbox(sender: MailSender, label: string, input: SendMailInput, event?: string) {
  const queued = await enqueue(sender, label, input, event);
  if (queued && queued !== "invalid") await deliver(sender, label, queued);
}

/**
 * Envoi demandé par un utilisateur : accepté dès que tous les messages sont en file.
 * Le premier message porte le destinataire principal, qui doit être valide.
 */
export async function sendDirect(sender: MailSender, label: string, inputs: SendMailInput[], event?: string) {
  const queued: Queued[] = [];
  for (const [i, input] of inputs.entries()) {
    let item: Awaited<ReturnType<typeof enqueue>>;
    try {
      item = await enqueue(sender, label, input, event);
    } catch (e) {
      await prisma.mailOutbox.deleteMany({ where: { id: { in: queued.map((q) => q.row.id) } } }).catch(() => {});
      throw e;
    }
    if (item === "invalid") {
      if (i === 0) throw new Error("MAIL_INVALID_RECIPIENT");
    } else if (item) queued.push(item);
  }
  for (const item of queued) await deliver(sender, label, item);
}

/** Envoi dont l’appelant attend la confirmation (relances, codes). Vrai si parti, maintenant ou auparavant. */
export async function sendConfirmed(sender: MailSender, label: string, input: SendMailInput, event?: string): Promise<boolean> {
  const to = recipientOf(input);
  if (!isValidMailAddress(to)) {
    await alertBadRecipient(label, to, input.subject, event);
    return false;
  }
  const idempotencyKey = keyOf(label, event, to);
  if (idempotencyKey && (await prisma.mailSent.findUnique({ where: { key: idempotencyKey } }))) return true;
  if (!idempotencyKey || !(await prisma.mailOutbox.findUnique({ where: { idempotencyKey }, select: { id: true } }))) await assertQueueRoom();
  // Ligne complète : une relance en échec est aussi rejouée par la file.
  const data = {
    label, toEmail: to, subject: input.subject, text: "", html: "", payload: encode(input),
    status: idempotencyKey ? "PENDING" : HELD, lastError: sender.enabled ? "" : "MAIL_DISABLED",
    nextAttemptAt: new Date(Date.now() + LEASE_MS)
  };
  const select = { id: true, idempotencyKey: true };
  const row = idempotencyKey
    ? await prisma.mailOutbox.upsert({ where: { idempotencyKey }, create: { ...data, idempotencyKey }, update: { ...data, attempts: { increment: 1 } }, select })
    : await prisma.mailOutbox.create({ data, select });
  // Un code à usage unique n’a plus de sens plus tard : l’appelant signale l’échec.
  const failed = (lastError: string) =>
    prisma.mailOutbox.updateMany({
      where: { id: row.id },
      data: idempotencyKey ? { lastError, nextAttemptAt: new Date(Date.now() + RETRY_DELAYS_MS[0]!) } : { lastError, status: "FAILED", ...CLEARED }
    });
  if (!sender.enabled) {
    if (!idempotencyKey) await failed("MAIL_DISABLED");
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
  if (!sender.enabled) return;
  const due = await prisma.mailOutbox.findMany({
    where: { status: "PENDING", nextAttemptAt: { lte: now } },
    orderBy: { nextAttemptAt: "asc" },
    take: 50
  });
  for (const row of due) {
    const claimed = await prisma.mailOutbox.updateMany({
      where: { id: row.id, status: "PENDING", nextAttemptAt: row.nextAttemptAt },
      data: { nextAttemptAt: new Date(now.getTime() + LEASE_MS) }
    });
    if (claimed.count === 0) continue;
    if (row.idempotencyKey && (await prisma.mailSent.findUnique({ where: { key: row.idempotencyKey } }))) {
      await markSent(row);
      continue;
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
          where: { id: row.id },
          data: { status: "FAILED", attempts, lastError: mailErrorText(error) || "erreur", ...CLEARED }
        });
      } else {
        await prisma.mailOutbox.updateMany({
          where: { id: row.id },
          data: { attempts, lastError: mailErrorText(error) || "erreur", nextAttemptAt: new Date(now.getTime() + delay) }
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
