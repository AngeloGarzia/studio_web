import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { prisma } from "../infra/db.js";
import { AppError } from "./http.js";

const TTL_MS = 15 * 60_000;
const WINDOW_MS = 60 * 60_000;
const MAX_SENDS = 5;
const MAX_ATTEMPTS = 5;

export const hashEmailCode = (email: string, code: string) => createHash("sha256").update(`${email}:${code}`).digest("hex");

/** Émet un code à usage unique, au plus cinq par heure et par adresse. */
export async function issueEmailCode(email: string): Promise<string> {
  const now = new Date();
  await prisma.emailProof.deleteMany({ where: { windowStart: { lt: new Date(now.getTime() - WINDOW_MS) } } });
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const fresh = { codeHash: hashEmailCode(email, code), attempts: 0, expiresAt: new Date(now.getTime() + TTL_MS) };
  const created = await prisma.emailProof.createMany({ data: [{ email, ...fresh, sends: 1, windowStart: now }], skipDuplicates: true });
  if (created.count === 1) return code;
  const renewed = await prisma.emailProof.updateMany({
    where: { email, sends: { lt: MAX_SENDS } },
    data: { ...fresh, sends: { increment: 1 } }
  });
  if (renewed.count === 0) throw new AppError("RATE_LIMITED", 429);
  return code;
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
