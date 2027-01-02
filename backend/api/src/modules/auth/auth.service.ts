import type { GuestProfile } from "./auth.repository.js";
import { randomUUID } from "node:crypto";
import { assertMailQueueRoom, logMailFailure, trackDispatch } from "../mail/mailOutbox.js";
import { issueSetupLink, takeAuthMailQuota } from "../../shared/accountLinks.js";
import { getPrimaryAppOrigin } from "../../config/appOrigin.js";
import { revokeToken, signAuthToken } from "../../middleware/auth.js";
import { AppError } from "../../shared/http.js";
import { hashPassword, hashRandomGuestPassword, hashSetupToken, normalizeEmail, verifyPassword } from "../../shared/password.js";
import type { AppRole } from "../../shared/roles.js";
import { noopSocketAccess, type SocketAccess } from "../../infra/socket.js";
import type { MailService } from "../mail/mail.service.js";
import type { AuthRepository } from "./auth.repository.js";
import type { ForgotPasswordBody, LoginBody, RegisterBody, SetupPasswordBody } from "./auth.dto.js";
import { parseUiLocale, type UiLocale } from "../../shared/uiLocale.js";

const MAX_FAILED_ATTEMPTS = 5;
const LOCK_MINUTES = 15;
const LINK_TTL_MS = 2 * 60 * 60 * 1000;

export type AuthUserView = {
  id: string;
  email: string;
  role: AppRole;
  profileName: string | null;
  phone?: string | null;
};

export type AuthSessionResult = {
  user: AuthUserView;
  token: string;
};

export type RegisterResult = { ok: true };

function toView(user: {
  id: string;
  email: string;
  role: AppRole;
  profileName: string | null;
  phone?: string | null;
}): AuthUserView {
  return {
    id: user.id,
    email: user.email,
    role: user.role,
    profileName: user.profileName,
    phone: user.phone
  };
}

export class AuthService {
  constructor(
    private readonly users: AuthRepository,
    private readonly mail: MailService,
    private readonly sockets: SocketAccess = noopSocketAccess
  ) {}

  async login(body: LoginBody): Promise<AuthSessionResult> {
    const email = normalizeEmail(body.email);
    const user = await this.users.findByEmailNormalized(email);

    if (user?.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
      throw new AppError("ACCOUNT_LOCKED", 423);
    }

    // Toujours comparer (hash fictif si inconnu) pour limiter le timing oracle.
    const ok = await verifyPassword(body.password, user?.passwordHash);

    if (!user || !ok || user.isGuest || user.mustSetPassword || user.blockedAt) {
      if (user && !user.isGuest && !user.mustSetPassword) {
        if (await this.users.recordFailedLogin(user.id, MAX_FAILED_ATTEMPTS, LOCK_MINUTES * 60_000)) {
          throw new AppError("ACCOUNT_LOCKED", 423);
        }
      }
      // Compte guest : même message que credentials invalides (pas d’énumération).
      throw new AppError("INVALID_CREDENTIALS", 401);
    }

    if (!(await this.users.clearLoginFailures(user.id))) throw new AppError("ACCOUNT_LOCKED", 423);
    const token = signAuthToken({
      sub: user.id,
      role: user.role,
      email: user.email,
      sessionVersion: user.sessionVersion
    });
    return { user: toView(user), token };
  }

  async logout(token: string | undefined): Promise<void> {
    const userId = await revokeToken(token);
    if (userId) await this.sockets.refreshUser(userId);
  }

  /** Le travail dépendant du compte part après la réponse : même durée que l’adresse existe ou non. */
  private background(label: string, fn: () => Promise<void>): RegisterResult {
    if (!this.mail.enabled) throw new AppError("MAIL_DISABLED", 503);
    trackDispatch(fn().catch((e) => logMailFailure(label, e)));
    return { ok: true };
  }

  /**
   * Le quota n’est pris qu’une fois l’envoi décidé, et rendu si la mise en
   * file échoue sans effet de bord. Dès qu’un compte est créé, keepQuota()
   * le conserve : sinon chaque alias +tag créerait un compte de plus
   * pendant une panne de file, quota remboursé à chaque fois.
   */
  private async withinQuota(email: string, send: (keepQuota: () => void) => Promise<void>) {
    const refund = await takeAuthMailQuota(email);
    if (!refund) return;
    let kept = false;
    try {
      await send(() => {
        kept = true;
      });
    } catch (e) {
      if (!kept) await refund();
      throw e;
    }
  }

  async register(body: RegisterBody, locale: UiLocale = "fr"): Promise<RegisterResult> {
    const email = normalizeEmail(body.email);
    return this.background("guest-claim", async () => {
      const eligible = (u: { isGuest: boolean; role: string; blockedAt: Date | null }) => u.isGuest && u.role === "CLIENT" && !u.blockedAt;
      let user = await this.users.findByEmailNormalized(email);
      if (user && !eligible(user)) return;
      // File pleine : aucun compte créé, aucun quota consommé.
      await assertMailQueueRoom("guest-claim", undefined, email);
      await this.withinQuota(email, async (keepQuota) => {
        if (!user) {
          // Aucun accès ni coordonnée avant preuve de l’adresse : tout se choisit via le lien reçu.
          try {
            user = await this.users.createClient({
              email,
              passwordHash: await hashRandomGuestPassword(),
              isGuest: true,
              selfRegistered: true,
              preferredLocale: locale
            });
            keepQuota();
          } catch (e) {
            if ((e as { code?: string }).code === "P2002") throw new Error("REGISTER_RACE", { cause: e });
            throw e;
          }
        }
        await this.sendGuestClaimLink(user, locale);
      });
    });
  }

  private async userForSetup(token: string) {
    const tokenHash = hashSetupToken(token);
    const user = await this.users.findByPasswordSetupHash(tokenHash);
    if (!user || !user.passwordSetupExpires) throw new AppError("TOKEN_INVALID", 400);
    if (user.passwordSetupExpires.getTime() < Date.now()) throw new AppError("TOKEN_EXPIRED", 400);
    return { user, tokenHash };
  }

  /** Seul le porteur du lien reçu par e-mail relit les coordonnées saisies avant activation. */
  async setupDetails(token: string) {
    const { user } = await this.userForSetup(token);
    if (!user.isGuest) return { confirmProfile: false as const };
    return {
      confirmProfile: true as const,
      profileName: user.profileName ?? "",
      phone: user.phone ?? "",
      ...(user.residenceAddress ? { residenceAddress: user.residenceAddress } : {})
    };
  }

  async setupPassword(body: SetupPasswordBody, locale: UiLocale = "fr"): Promise<AuthSessionResult> {
    const { user, tokenHash } = await this.userForSetup(body.token);
    let profile: GuestProfile | undefined;
    if (user.isGuest) {
      const profileName = body.profileName || null;
      // Seul ce que le titulaire a vu et confirmé survit.
      const split = [user.firstName, user.lastName].filter(Boolean).join(" ").trim();
      const same = profileName !== null && profileName === split;
      profile = {
        profileName,
        phone: body.phone || null,
        firstName: same ? user.firstName : null,
        lastName: same ? user.lastName : null,
        residenceAddress: body.residenceAddress || null,
        preferredLocale: locale
      };
    }
    const updated = await this.users.completePasswordSetup(user.id, tokenHash, await hashPassword(body.password), profile);
    if (!updated) throw new AppError("TOKEN_INVALID", 400);
    await this.sockets.refreshUser(updated.id);
    const token = signAuthToken({
      sub: updated.id,
      role: updated.role,
      email: updated.email,
      sessionVersion: updated.sessionVersion
    });
    return { user: toView(updated), token };
  }

  /**
   * Envoie un lien de réinitialisation si le compte existe.
   * Réponse toujours ok (pas d’énumération d’emails).
   */
  async forgotPassword(body: ForgotPasswordBody, locale: UiLocale = "fr"): Promise<{ ok: true }> {
    const email = normalizeEmail(body.email);
    return this.background("forgot-password", async () => {
      const user = await this.users.findByEmailNormalized(email);
      if (!user || user.blockedAt) return;
      const mailLocale = parseUiLocale(user.preferredLocale === "en" || locale === "en" ? "en" : user.preferredLocale);
      await this.withinQuota(email, async () => {
        if (user.isGuest) return this.sendGuestClaimLink(user, mailLocale);
        await assertMailQueueRoom("password-reset", undefined, email);
        const { token, rollback } = await issueSetupLink(user.id, LINK_TTL_MS);
        try {
          await this.mail.sendPasswordReset({
            to: user.email,
            name: user.profileName?.trim() || "",
            resetUrl: `${getPrimaryAppOrigin()}/choisir-mot-de-passe?token=${token}`,
            locale: mailLocale,
            event: randomUUID()
          });
        } catch (e) {
          await rollback().catch(() => {});
          throw e;
        }
      });
    });
  }

  private async sendGuestClaimLink(
    user: { id: string; email: string; profileName: string | null; preferredLocale?: "fr" | "en" },
    locale: UiLocale = "fr"
  ): Promise<void> {
    await assertMailQueueRoom("guest-claim", undefined, user.email);
    const { token, rollback } = await issueSetupLink(user.id, LINK_TTL_MS);
    try {
      await this.mail.sendGuestAccountClaim({
        to: user.email,
        name: user.profileName?.trim() || "",
        setupUrl: `${getPrimaryAppOrigin()}/choisir-mot-de-passe?token=${token}`,
        locale: parseUiLocale(user.preferredLocale === "en" || locale === "en" ? "en" : locale),
        event: randomUUID()
      });
    } catch (e) {
      await rollback().catch(() => {});
      throw e;
    }
  }

  async me(userId: string): Promise<AuthUserView> {
    const user = await this.users.findById(userId);
    if (!user || user.isGuest || user.mustSetPassword) throw new AppError("UNAUTHENTICATED", 401);
    if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
      throw new AppError("ACCOUNT_LOCKED", 423);
    }
    return toView(user);
  }

  async savePreferredLocale(userId: string, locale: UiLocale): Promise<void> {
    const user = await this.users.findById(userId);
    if (!user || user.isGuest || user.mustSetPassword) throw new AppError("UNAUTHENTICATED", 401);
    await this.users.setPreferredLocale(userId, locale);
  }
}
