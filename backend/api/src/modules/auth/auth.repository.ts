import type { PrismaClient, User } from "@prisma/client";
import { findUserIdByEmail } from "../../shared/accountLinks.js";

export type AuthUserRow = Pick<
  User,
  | "id"
  | "email"
  | "passwordHash"
  | "role"
  | "profileName"
  | "phone"
  | "isGuest"
  | "mustSetPassword"
  | "failedLoginAttempts"
  | "lockedUntil"
  | "sessionVersion"
  | "blockedAt"
  | "preferredLocale"
>;

export type GuestProfile = { profileName: string | null; phone: string | null; firstName: string | null; lastName: string | null; residenceAddress: string | null; preferredLocale: "fr" | "en" };

export interface AuthRepository {
  findByEmailNormalized(email: string): Promise<AuthUserRow | null>;
  findById(id: string): Promise<AuthUserRow | null>;
  createClient(data: {
    email: string;
    passwordHash: string;
    profileName?: string | null;
    phone?: string | null;
    isGuest?: boolean;
    selfRegistered?: boolean;
    preferredLocale?: "fr" | "en";
  }): Promise<AuthUserRow>;
  /** Renvoie true si le compte est verrouillé. */
  recordFailedLogin(id: string, maxAttempts: number, lockMs: number): Promise<boolean>;
  /** Renvoie false si un verrou a été posé entre-temps. */
  clearLoginFailures(id: string): Promise<boolean>;
  findByPasswordSetupHash(hash: string): Promise<(AuthUserRow & { passwordSetupExpires: Date | null; firstName: string | null; lastName: string | null; residenceAddress: string | null }) | null>;
  completePasswordSetup(id: string, tokenHash: string, passwordHash: string, profile?: GuestProfile): Promise<AuthUserRow | null>;
  setPreferredLocale(id: string, locale: "fr" | "en"): Promise<void>;
}

const authUserSelect = {
  id: true,
  email: true,
  passwordHash: true,
  role: true,
  profileName: true,
  phone: true,
  isGuest: true,
  mustSetPassword: true,
  failedLoginAttempts: true,
  lockedUntil: true,
  sessionVersion: true,
  blockedAt: true,
  preferredLocale: true
} as const;

export class PrismaAuthRepository implements AuthRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findByEmailNormalized(email: string) {
    const id = await findUserIdByEmail(email, this.prisma);
    if (!id) return null;
    return this.prisma.user.findUnique({
      where: { id },
      select: authUserSelect
    });
  }

  findById(id: string) {
    return this.prisma.user.findUnique({
      where: { id },
      select: authUserSelect
    });
  }

  createClient(data: {
    email: string;
    passwordHash: string;
    profileName?: string | null;
    phone?: string | null;
    isGuest?: boolean;
    selfRegistered?: boolean;
    preferredLocale?: "fr" | "en";
  }) {
    return this.prisma.user.create({
      data: {
        email: data.email,
        passwordHash: data.passwordHash,
        role: "CLIENT",
        isGuest: data.isGuest ?? false,
        selfRegistered: data.selfRegistered ?? false,
        preferredLocale: data.preferredLocale ?? "fr",
        profileName: data.profileName ?? undefined,
        phone: data.phone ?? undefined
      },
      select: authUserSelect
    });
  }

  async recordFailedLogin(id: string, maxAttempts: number, lockMs: number) {
    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      // L’incrément pose un verrou de ligne : les échecs simultanés sont comptés un par un.
      const { count } = await tx.user.updateMany({
        where: { id, OR: [{ lockedUntil: null }, { lockedUntil: { lte: now } }] },
        data: { failedLoginAttempts: { increment: 1 }, lockedUntil: null }
      });
      if (count === 0) return true;
      const row = await tx.user.findUniqueOrThrow({ where: { id }, select: { failedLoginAttempts: true } });
      if (row.failedLoginAttempts < maxAttempts) return false;
      await tx.user.update({ where: { id }, data: { failedLoginAttempts: 0, lockedUntil: new Date(now.getTime() + lockMs) } });
      return true;
    });
  }

  async clearLoginFailures(id: string) {
    const { count } = await this.prisma.user.updateMany({
      where: { id, OR: [{ lockedUntil: null }, { lockedUntil: { lte: new Date() } }] },
      data: { failedLoginAttempts: 0, lockedUntil: null }
    });
    return count > 0;
  }

  findByPasswordSetupHash(hash: string) {
    return this.prisma.user.findUnique({
      where: { passwordSetupTokenHash: hash },
      select: {
        ...authUserSelect,
        passwordSetupExpires: true,
        firstName: true,
        lastName: true,
        residenceAddress: true
      }
    });
  }

  async completePasswordSetup(id: string, tokenHash: string, passwordHash: string, profile?: GuestProfile) {
    const consumed = await this.prisma.user.updateMany({
      where: {
        id,
        passwordSetupTokenHash: tokenHash,
        passwordSetupExpires: { gt: new Date() }
      },
      data: {
        ...profile,
        passwordHash,
        passwordSetupTokenHash: null,
        passwordSetupExpires: null,
        passwordSetupSeed: null,
        selfRegistered: false,
        failedLoginAttempts: 0,
        lockedUntil: null,
        isGuest: false,
        mustSetPassword: false,
        sessionVersion: { increment: 1 }
      }
    });
    if (consumed.count !== 1) return null;
    return this.findById(id);
  }

  async setPreferredLocale(id: string, locale: "fr" | "en") {
    await this.prisma.user.update({ where: { id }, data: { preferredLocale: locale } });
  }
}
