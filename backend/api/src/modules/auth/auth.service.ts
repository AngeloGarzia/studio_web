import type { GuestProfile } from "./auth.repository.js";
import { logMailFailure } from "../mail/mailOutbox.js";
import { getPrimaryAppOrigin } from "../../config/appOrigin.js";
import { revokeToken, signAuthToken } from "../../middleware/auth.js";
import { AppError } from "../../shared/http.js";
import { hashPassword, hashRandomGuestPassword, hashSetupToken, makeSetupToken, normalizeEmail, verifyPassword } from "../../shared/password.js";
import type { AppRole } from "../../shared/roles.js";
import { noopSocketAccess, type SocketAccess } from "../../infra/socket.js";
import type { MailService } from "../mail/mail.service.js";
import type { AuthRepository } from "./auth.repository.js";
import type { ForgotPasswordBody, LoginBody, RegisterBody, SetupPasswordBody } from "./auth.dto.js";
import { parseUiLocale, type UiLocale } from "../../shared/uiLocale.js";

const MAX_FAILED_ATTEMPTS = 5;
const LOCK_MINUTES = 15;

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

  async register(body: RegisterBody, locale: UiLocale = "fr"): Promise<RegisterResult> {
    const email = normalizeEmail(body.email);
    if (!this.mail.enabled) throw new AppError("MAIL_DISABLED", 503);
    let user = await this.users.findByEmailNormalized(email);
    if (!user) {
      // Aucun accès avant preuve de l’adresse : le mot de passe se choisit via le lien reçu.
      try {
        user = await this.users.createClient({
          email,
          passwordHash: await hashRandomGuestPassword(),
          profileName: body.profileName,
          phone: body.phone,
          isGuest: true,
          preferredLocale: locale
        });
      } catch (e) {
        if ((e as { code?: string }).code === "P2002") return { ok: true };
        throw e;
      }
    }
    if (user.isGuest && user.role === "CLIENT") await this.sendGuestClaimLink(user, locale);
    // Même réponse dans tous les cas : pas d’énumération, pas de session.
    return { ok: true };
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
    return { confirmProfile: true as const, profileName: user.profileName ?? "", phone: user.phone ?? "" };
  }

  async setupPassword(body: SetupPasswordBody): Promise<AuthSessionResult> {
    const { user, tokenHash } = await this.userForSetup(body.token);
    let profile: GuestProfile | undefined;
    if (user.isGuest) {
      const profileName = body.profileName || null;
      const same = profileName !== null && profileName === user.profileName?.trim();
      profile = {
        profileName,
        phone: body.phone || null,
        ...(same ? {} : { firstName: null, lastName: null, residenceAddress: null })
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
    if (!this.mail.enabled) throw new AppError("MAIL_DISABLED", 503);
    const user = await this.users.findByEmailNormalized(email);
    if (user) {
      const mailLocale = parseUiLocale(user.preferredLocale === "en" || locale === "en" ? "en" : user.preferredLocale);
      const setup = makeSetupToken();
      const expires = new Date(Date.now() + 2 * 60 * 60 * 1000);
      await this.users.setPasswordSetup(user.id, setup.hash, expires);
      const resetUrl = `${getPrimaryAppOrigin()}/choisir-mot-de-passe?token=${setup.token}`;
      try {
        if (user.isGuest) {
          await this.mail.sendGuestAccountClaim({
            to: user.email,
            name: user.profileName?.trim() || "",
            setupUrl: resetUrl,
            locale: mailLocale
          });
        } else {
          await this.mail.sendPasswordReset({
            to: user.email,
            name: user.profileName?.trim() || "",
            resetUrl,
            locale: mailLocale
          });
        }
      } catch (e) {
        logMailFailure("forgot-password", e);
      }
    }
    return { ok: true };
  }

  private async sendGuestClaimLink(
    user: { id: string; email: string; profileName: string | null; preferredLocale?: "fr" | "en" },
    locale: UiLocale = "fr"
  ): Promise<void> {
    const setup = makeSetupToken();
    const expires = new Date(Date.now() + 2 * 60 * 60 * 1000);
    await this.users.setPasswordSetup(user.id, setup.hash, expires);
    const setupUrl = `${getPrimaryAppOrigin()}/choisir-mot-de-passe?token=${setup.token}`;
    try {
      await this.mail.sendGuestAccountClaim({
        to: user.email,
        name: user.profileName?.trim() || "",
        setupUrl,
        locale: parseUiLocale(user.preferredLocale === "en" || locale === "en" ? "en" : locale)
      });
    } catch (e) {
      // Réponse identique à un e-mail déjà pris, même si l’envoi échoue.
      logMailFailure("guest-claim", e);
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
