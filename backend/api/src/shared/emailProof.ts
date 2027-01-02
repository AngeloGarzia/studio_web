import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { prisma } from "../infra/db.js";
import { canonicalMailbox } from "./accountLinks.js";
import { AppError } from "./http.js";
import { keyedHash } from "./secretBox.js";

const TTL_MS = 15 * 60_000;
const WINDOW_MS = 60 * 60_000;
const MAX_SENDS = 5;
const MAX_ATTEMPTS = 5;

export const hashEmailCode = (email: string, code: string) => createHash("sha256").update(`${email}:${code}`).digest("hex");
export const codeQuotaKey = (email: string) => keyedHash("code-quota", canonicalMailbox(email));

/** Émet un code à usage unique, au plus cinq par heure et par boîte. */
export async function issueEmailCode(email: string): Promise<string> {
  const now = new Date();
  const expired = { windowStart: { lt: new Date(now.getTime() - WINDOW_MS) } };
  await prisma.emailProof.deleteMany({ where: expired });
  const key = codeQuotaKey(email);
  await prisma.authMailQuota.deleteMany({ where: { key, ...expired } });
  await prisma.authMailQuota.createMany({ data: [{ key, sends: 0, windowStart: now, lastSentAt: now }], skipDuplicates: true });
  const taken = await prisma.authMailQuota.updateMany({ where: { key, sends: { lt: MAX_SENDS } }, data: { sends: { increment: 1 }, lastSentAt: now } });
  if (taken.count === 0) throw new AppError("RATE_LIMITED", 429);
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const fresh = { codeHash: hashEmailCode(email, code), attempts: 0, expiresAt: new Date(now.getTime() + TTL_MS) };
  await prisma.emailProof.upsert({ where: { email }, create: { email, ...fresh, sends: 1, windowStart: now }, update: { ...fresh, sends: { increment: 1 } } });
  return code;
}

/** Code non parti : la place est rendue. */
export async function refundEmailCode(email: string) {
  await prisma.authMailQuota.updateMany({ where: { key: codeQuotaKey(email), sends: { gt: 0 } }, data: { sends: { decrement: 1 } } });
}

/** Réserve le code ; la fonction rendue le libère si la suite échoue. */
export async function consumeEmailCode(email: string, code: string): Promise<() => Promise<void>> {
  const invalid = new AppError("EMAIL_CODE_INVALID", 400);
  const tried = await prisma.emailProof.updateMany({
    where: { email, attempts: { lt: MAX_ATTEMPTS }, expiresAt: { gt: new Date() }, codeHash: { not: "" } },
    data: { attempts: { increment: 1 } }
  });
  if (tried.count === 0) throw invalid;
  const row = await prisma.emailProof.findUnique({ where: { email } });
  const hash = hashEmailCode(email, code);
  if (!row || row.codeHash.length !== hash.length || !timingSafeEqual(Buffer.from(row.codeHash), Buffer.from(hash))) throw invalid;
  // La ligne reste pour conserver le plafond d’envois horaire.
  const used = await prisma.emailProof.updateMany({ where: { email, codeHash: hash }, data: { codeHash: `used:${hash}` } });
  if (used.count === 0) throw invalid;
  return async () => {
    await prisma.emailProof.updateMany({ where: { email, codeHash: `used:${hash}` }, data: { codeHash: hash, attempts: { decrement: 1 } } });
  };
}
