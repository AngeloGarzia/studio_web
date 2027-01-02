import { prisma } from "../../infra/db.js";
import type { MailSender, SendMailInput } from "../../infra/mail.js";

const MIN = 60_000;
/** Délais avant chaque nouvel essai. */
const RETRY_DELAYS_MS = [5 * MIN, 15 * MIN, 60 * MIN, 180 * MIN, 360 * MIN];
const LEASE_MS = 10 * MIN;
const FAILED_RETENTION_MS = 30 * 24 * 60 * MIN;

export function mailErrorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? "erreur");
  return raw.replace(/[^\s<>"',;:]+@[^\s<>"',;:]+/g, "[email]").trim().slice(-300);
}

export function logMailFailure(label: string, error: unknown) {
  console.error(`[mail] échec ${label} : ${mailErrorText(error)}`);
}

export async function queueFailedMail(label: string, input: SendMailInput, error: unknown) {
  logMailFailure(label, error);
  const to = input.to[0];
  if (!to) return;
  try {
    await prisma.mailOutbox.create({
      data: {
        label,
        toEmail: to.email.trim().toLowerCase(),
        toName: to.name ?? null,
        subject: input.subject,
        text: input.text,
        html: input.html,
        lastError: mailErrorText(error),
        nextAttemptAt: new Date(Date.now() + RETRY_DELAYS_MS[0]!)
      }
    });
  } catch (e) {
    console.error(`[mail][alerte] ${label} perdu, file indisponible : ${mailErrorText(e)}`);
  }
}

const inFlight = new Set<Promise<unknown>>();

export function trackDispatch(task: Promise<unknown>) {
  inFlight.add(task);
  void task.finally(() => inFlight.delete(task));
}

/** Attend la fin des envois en cours, dans la limite donnée. */
export async function settleDispatches(maxMs = 2000) {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([Promise.allSettled([...inFlight]), new Promise((res) => (timer = setTimeout(res, maxMs)))]);
  clearTimeout(timer);
}

/** La ligne existe avant le premier envoi : un arrêt brutal laisse la reprise la renvoyer. */
export async function sendWithOutbox(sender: MailSender, label: string, input: SendMailInput) {
  const to = input.to[0];
  let id: string | null = null;
  if (to) {
    try {
      id = (
        await prisma.mailOutbox.create({
          data: {
            label,
            toEmail: to.email.trim().toLowerCase(),
            toName: to.name ?? null,
            subject: input.subject,
            text: input.text,
            html: input.html,
            lastError: "",
            nextAttemptAt: new Date(Date.now() + LEASE_MS)
          },
          select: { id: true }
        })
      ).id;
    } catch (e) {
      console.error(`[mail][alerte] ${label} : file indisponible avant envoi : ${mailErrorText(e)}`);
    }
  }
  try {
    await sender.send(input);
  } catch (error) {
    if (!id) return queueFailedMail(label, input, error);
    logMailFailure(label, error);
    await prisma.mailOutbox.updateMany({
      where: { id },
      data: { lastError: mailErrorText(error), nextAttemptAt: new Date(Date.now() + RETRY_DELAYS_MS[0]!) }
    });
    return;
  }
  if (id) await prisma.mailOutbox.deleteMany({ where: { id } });
}

export async function retryQueuedMails(sender: MailSender, now = new Date()) {
  await prisma.mailOutbox.deleteMany({
    where: { status: "FAILED", createdAt: { lt: new Date(now.getTime() - FAILED_RETENTION_MS) } }
  });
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
    try {
      await sender.send({
        to: [{ email: row.toEmail, name: row.toName ?? undefined }],
        subject: row.subject,
        text: row.text,
        html: row.html
      });
    } catch (error) {
      const attempts = row.attempts + 1;
      const delay = RETRY_DELAYS_MS[attempts - 1];
      logMailFailure(`${row.label} (essai ${attempts})`, error);
      if (delay === undefined) {
        console.error(`[mail][alerte] ${row.label} abandonné après ${attempts} essais (${row.id})`);
        await prisma.mailOutbox.updateMany({
          where: { id: row.id },
          data: { status: "FAILED", attempts, lastError: mailErrorText(error), text: "", html: "", toName: null }
        });
      } else {
        await prisma.mailOutbox.updateMany({
          where: { id: row.id },
          data: { attempts, lastError: mailErrorText(error), nextAttemptAt: new Date(now.getTime() + delay) }
        });
      }
      continue;
    }
    await prisma.mailOutbox.deleteMany({ where: { id: row.id } });
  }
}

export function listMailFailures() {
  return prisma.mailOutbox.findMany({
    where: { status: "FAILED" },
    orderBy: { createdAt: "desc" },
    take: 100,
    select: { id: true, label: true, toEmail: true, subject: true, attempts: true, lastError: true, createdAt: true }
  });
}
