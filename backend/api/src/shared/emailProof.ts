import { randomInt, timingSafeEqual } from "node:crypto";
import { prisma } from "../infra/db.js";
import { canonicalMailbox } from "./accountLinks.js";
import { AppError } from "./http.js";
import { keyedHash } from "./secretBox.js";

const TTL_MS = 15 * 60_000;
const WINDOW_MS = 60 * 60_000;
const MAX_SENDS = 5;
const MAX_ATTEMPTS = 5;

/**
 * Empreinte à clé serveur : un code à 6 chiffres ne se retrouve pas par
 * force brute sur la base seule. Les codes émis avant ce changement sont
 * invalidés (durée de vie 15 minutes, acceptable).
 */
export const hashEmailCode = (email: string, code: string) => keyedHash("email-code", `${email}:${code}`);
export const codeQuotaKey = (email: string) => keyedHash("code-quota", canonicalMailbox(email));

export type IssuedEmailCode = {
  code: string;
  /**
   * Code non parti : restaure le code précédent (s’il n’a pas été remplacé
   * entre-temps) et rend la place de quota.
   */
  rollback: () => Promise<void>;
};

/** Émet un code à usage unique, au plus cinq par heure et par boîte. */
export async function issueEmailCode(email: string): Promise<IssuedEmailCode> {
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
  const snapshot = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"email-proof:" + email}))`;
    const before = await tx.emailProof.findUnique({ where: { email } });
    await tx.emailProof.upsert({
      where: { email },
      create: { email, ...fresh, sends: 1, windowStart: now },
      update: { ...fresh, sends: { increment: 1 } }
    });
    return before;
  });
  return {
    code,
    rollback: async () => {
      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"email-proof:" + email}))`;
        if (snapshot) {
          await tx.emailProof.updateMany({
            where: { email, codeHash: fresh.codeHash },
            data: {
              codeHash: snapshot.codeHash,
              attempts: snapshot.attempts,
              expiresAt: snapshot.expiresAt,
              sends: snapshot.sends,
              windowStart: snapshot.windowStart
            }
          });
        } else {
          await tx.emailProof.deleteMany({ where: { email, codeHash: fresh.codeHash } });
        }
      });
      await prisma.authMailQuota.updateMany({ where: { key, sends: { gt: 0 } }, data: { sends: { decrement: 1 } } });
    }
  };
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
