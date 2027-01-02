import { randomBytes } from "node:crypto";
import { domainToASCII } from "node:url";
import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "../infra/db.js";
import { AppError } from "./http.js";
import { hashSetupToken, normalizeEmail } from "./password.js";
import { keyedHash } from "./secretBox.js";

const GAP_MS = 5 * 60_000;
const WINDOW_MS = 60 * 60_000;
const MAX_PER_WINDOW = 3;
const MIN_REMAINING_MS = 15 * 60_000;

/** Recherche exacte insensible à la casse, sans joker ILIKE. */
export async function findUserIdByEmail(email: string, db: PrismaClient | Prisma.TransactionClient = prisma): Promise<string | null> {
  const wanted = normalizeEmail(email);
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "User" WHERE lower(btrim("email")) = ${wanted} ORDER BY ("email" = ${wanted}) DESC, "createdAt" ASC LIMIT 1`;
  return rows[0]?.id ?? null;
}

export async function assertEmailFree(email: string, exceptId?: string) {
  const id = await findUserIdByEmail(email);
  if (id && id !== exceptId) throw new AppError("EMAIL_TAKEN", 409);
}

/**
 * Domaines alias d’une même boîte : l’adresse @me.com et @icloud.com (et
 * @mac.com) aboutissent à la même boîte Apple, de même @protonmail.com et
 * @pm.me chez Proton, @googlemail.com chez Gmail. Outlook et Hotmail ne
 * sont pas fusionnés : ce sont des boîtes distinctes.
 */
const DOMAIN_ALIASES: Record<string, string> = {
  "googlemail.com": "gmail.com",
  "me.com": "icloud.com",
  "mac.com": "icloud.com",
  "protonmail.com": "proton.me",
  "pm.me": "proton.me"
};

/**
 * Boîte visée, pour les plafonds seulement : NFC, sans +tag, domaine sans
 * point final et en ASCII (IDNA), alias de domaine ramenés à la boîte, et
 * sans points chez Gmail.
 */
export function canonicalMailbox(email: string): string {
  const clean = email.normalize("NFC").trim().toLowerCase().normalize("NFC");
  const at = clean.lastIndexOf("@");
  if (at < 1) return clean;
  let local = clean.slice(0, at).split("+")[0] || clean.slice(0, at);
  const rawDomain = clean.slice(at + 1).replace(/\.+$/, "");
  const domain = (domainToASCII(rawDomain) || rawDomain).replace(/\.+$/, "");
  const canonicalDomain = DOMAIN_ALIASES[domain] ?? domain;
  if (canonicalDomain === "gmail.com") local = local.replaceAll(".", "") || local;
  return `${local}@${canonicalDomain}`;
}

export const authQuotaKey = (email: string) => keyedHash("auth-quota", canonicalMailbox(email));

/**
 * Un lien au plus toutes les 5 minutes et trois par heure pour une même boîte.
 * Rend de quoi restituer la place si aucun e-mail ne part, ou null si le plafond est atteint.
 */
export async function takeAuthMailQuota(email: string): Promise<(() => Promise<void>) | null> {
  const key = authQuotaKey(email);
  const now = new Date();
  await prisma.authMailQuota.deleteMany({ where: { key, windowStart: { lte: new Date(now.getTime() - WINDOW_MS) } } });
  const created = await prisma.authMailQuota.createMany({ data: [{ key, windowStart: now, lastSentAt: now }], skipDuplicates: true });
  if (created.count === 1) return async () => void (await prisma.authMailQuota.deleteMany({ where: { key, lastSentAt: now } }));
  const before = await prisma.authMailQuota.findUnique({ where: { key } });
  if (!before) return null;
  const next = await prisma.authMailQuota.updateMany({
    where: { key, sends: { lt: MAX_PER_WINDOW }, lastSentAt: { equals: before.lastSentAt, lte: new Date(now.getTime() - GAP_MS) } },
    data: { sends: { increment: 1 }, lastSentAt: now }
  });
  if (next.count !== 1) return null;
  return async () => void (await prisma.authMailQuota.updateMany({ where: { key, lastSentAt: now }, data: { sends: { decrement: 1 }, lastSentAt: before.lastSentAt } }));
}

const derive = (userId: string, seed: string) => keyedHash("setup-link", `${userId}:${seed}`);

export type IssuedSetupLink = {
  token: string;
  /**
   * Restaure le lien précédent si l’e-mail n’est pas parti, à condition
   * qu’aucun lien plus récent ne l’ait remplacé entre-temps.
   */
  rollback: () => Promise<void>;
};

/**
 * Renvoie le lien encore valide s’il existe, sinon en crée un.
 * La base ne garde que la graine : sans la clé serveur, le jeton reste inconnu.
 */
export async function issueSetupLink(userId: string, ttlMs: number, opts: { extend?: boolean; rotate?: boolean } = {}): Promise<IssuedSetupLink> {
  const issued = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
    const u = await tx.user.findUniqueOrThrow({
      where: { id: userId },
      select: { passwordSetupSeed: true, passwordSetupTokenHash: true, passwordSetupExpires: true }
    });
    const snapshot = {
      passwordSetupSeed: u.passwordSetupSeed,
      passwordSetupTokenHash: u.passwordSetupTokenHash,
      passwordSetupExpires: u.passwordSetupExpires
    };
    const now = Date.now();
    const expires = new Date(now + ttlMs);
    if (!opts.rotate && u.passwordSetupSeed && u.passwordSetupExpires && u.passwordSetupExpires.getTime() - now > MIN_REMAINING_MS) {
      const token = derive(userId, u.passwordSetupSeed);
      if (hashSetupToken(token) === u.passwordSetupTokenHash) {
        if (opts.extend && expires > u.passwordSetupExpires) {
          await tx.user.update({ where: { id: userId }, data: { passwordSetupExpires: expires } });
          return { token, snapshot, appliedHash: u.passwordSetupTokenHash, appliedExpires: expires };
        }
        return { token, snapshot, appliedHash: u.passwordSetupTokenHash, appliedExpires: u.passwordSetupExpires };
      }
    }
    const seed = randomBytes(16).toString("hex");
    const token = derive(userId, seed);
    const appliedHash = hashSetupToken(token);
    await tx.user.update({
      where: { id: userId },
      data: { passwordSetupSeed: seed, passwordSetupTokenHash: appliedHash, passwordSetupExpires: expires }
    });
    return { token, snapshot, appliedHash, appliedExpires: expires };
  });
  return {
    token: issued.token,
    rollback: async () => {
      await prisma.user.updateMany({
        where: { id: userId, passwordSetupTokenHash: issued.appliedHash, passwordSetupExpires: issued.appliedExpires },
        data: issued.snapshot
      });
    }
  };
}
