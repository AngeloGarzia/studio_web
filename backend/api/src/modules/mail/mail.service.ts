import { getEnv } from "../../config/env.js";
import { getPrimaryAppOrigin } from "../../config/appOrigin.js";
import { isValidMailAddress, type MailSender, type SendMailInput } from "../../infra/mail.js";
import { alertBadRecipient, alertLostMail, logMailFailure, sendConfirmed, sendDirect, sendWithOutbox, trackDispatch, retryQueuedMails, type MailSendOptions } from "./mailOutbox.js";
import { keyedHash, sha256 } from "../../shared/secretBox.js";
import { eurosToLetters, formatEuro, formatYmdLong } from "../../shared/eurosFr.js";
import { renderQuittancePdf, type QuittanceSignature } from "./quittancePdf.js";
import type { SettingsRepository } from "../settings/settings.repository.js";
import { parseUiLocale, type UiLocale } from "../../shared/uiLocale.js";
import { formatStayPeriod, mailCopy, statusLabel } from "./mailCopy.js";

export type BookingMailPayload = {
  bookingId: string;
  startDate: Date;
  endDate: Date;
  status: string;
  guestName?: string | null;
  guestEmail: string;
  guestPhone?: string | null;
  notes?: string | null;
  equipment?: string | null;
  ancillaryTotalCents?: number;
  /** Copies distinctes aux propriétaires de l’établissement (envoi manuel admin). */
  copies?: Array<{ email: string; name: string }>;
  locale?: UiLocale;
};

export type QuittanceMailPayload = {
  to: string;
  guestName?: string | null;
  bailleurName: string;
  bailleurAddress: string;
  bailleurPhone: string;
  bailleurEmail: string;
  tenantName: string;
  tenantAddress?: string;
  logement: string;
  periodFrom: string;
  periodTo: string;
  rentCents: number;
  chargesCents: number;
  receivedCents: number;
  paymentDate: string;
  paymentMethod: string;
  place: string;
  issueDate: string;
  feeLines: Array<{ label: string; priceCents: number }>;
  /** Copies distinctes, une par propriétaire, en plus du locataire. */
  copies?: Array<{ email: string; name: string }>;
  /** Autres locataires de la même quittance, chacun avec le message qui lui est adressé. */
  alsoTo?: Array<{ email: string; name: string }>;
  occupants?: Array<{ name: string; email?: string; phone?: string; address?: string }>;
  signatures?: QuittanceSignature[];
  platformProof?: { platform: string; image: Buffer };
  platform?: string;
  furnishedTourism?: boolean;
  extraAttachments?: Array<{ filename: string; content: Buffer; contentType: string }>;
};

type Notice = { to: string; name?: string | null; subject: string; text: string; locale?: UiLocale; event?: string; dedupeMs?: number };

/**
 * Propriétaires sans adresse utilisable : leur copie est signalée à l’admin.
 * Trace identifiée par propriétaire et événement, attendue par l’appelant
 * (un seul appel, après validation) et dédupliquée sur l’événement.
 */
export async function alertUnreachableOwners(
  label: string,
  owners: Array<{ id?: string; email: string | null }>,
  subject: string,
  event: string
): Promise<void> {
  for (const owner of owners) {
    if (!isValidMailAddress(owner.email?.trim() ?? "")) {
      await alertBadRecipient(label, owner.email, subject, `${event}:noemail:${owner.id ?? owner.email?.trim().toLowerCase() ?? "sans-adresse"}`);
    }
  }
}

const uniqueRecipients = <T extends { email: string }>(list: T[]) =>
  list.filter((item, index) => list.findIndex((o) => o.email.trim().toLowerCase() === item.email.trim().toLowerCase()) === index);

/** Destinataires propriétaire : uniquement les fiches de l’établissement, jamais une adresse saisie librement. */
export function quittanceOwnerCopies(
  owners: Array<{ email: string | null; firstName: string; lastName: string }>,
  tenantEmail: string,
  _bailleurEmail: string
): Array<{ email: string; name: string }> {
  const tenant = tenantEmail.trim().toLowerCase();
  const copies = new Map<string, { email: string; name: string }>();
  const add = (raw: string | null | undefined, name: string) => {
    const email = raw?.trim() ?? "";
    const key = email.toLowerCase();
    if (!isValidMailAddress(key) || key === tenant || copies.has(key)) return;
    copies.set(key, { email, name: name.trim() });
  };
  for (const owner of owners) add(owner.email, `${owner.firstName} ${owner.lastName}`.trim());
  return [...copies.values()];
}

export type OwnerContact = {
  studioName: string;
  ownerName: string | null;
  phone: string | null;
  publicEmail: string | null;
  address: string | null;
};

/** Palette alignée sur frontend/web/tailwind.config.ts */
const BRAND = {
  water50: "#ecfeff",
  water100: "#cffafe",
  water200: "#a5f3fc",
  water600: "#0891b2",
  water700: "#0e7490",
  water900: "#164e63",
  sun50: "#fff8e8",
  sun100: "#ffefc5",
  sun300: "#ffd166",
  slate600: "#475569",
  slate700: "#334155",
  slate800: "#1e293b",
  slate900: "#0f172a",
  white: "#ffffff",
  rose600: "#e11d48"
} as const;

const FONT_SANS =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const FONT_SERIF = "Georgia, 'Times New Roman', Times, serif";

/** Date civile UTC → « lundi 12 janvier 2027 » (nuits stockées à minuit UTC). */
function formatFrenchLongDate(d: Date): string {
  return new Intl.DateTimeFormat("fr-FR", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC"
  }).format(d);
}

/** Ex. « du lundi 12 janvier au dimanche 2 février 2027 » (arrivée → départ). */
function formatStayPeriodFr(start: Date, end: Date): string {
  const from = formatFrenchLongDate(start);
  const to = formatFrenchLongDate(end);
  const yFrom = start.getUTCFullYear();
  const yTo = end.getUTCFullYear();
  if (yFrom === yTo) {
    const fromSansAnnee = new Intl.DateTimeFormat("fr-FR", {
      weekday: "long",
      day: "numeric",
      month: "long",
      timeZone: "UTC"
    }).format(start);
    return `du ${fromSansAnnee} au ${to}`;
  }
  return `du ${from} au ${to}`;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function statusLabelFr(status: string): string {
  switch (status) {
    case "CONFIRMED":
      return "confirmée";
    case "CANCELLED":
      return "annulée";
    case "PENDING":
    default:
      return "en attente";
  }
}

function statusBadgeColors(status: string): { bg: string; fg: string } {
  switch (status) {
    case "CONFIRMED":
      return { bg: BRAND.rose600, fg: BRAND.white };
    case "CANCELLED":
      return { bg: "#e2e8f0", fg: BRAND.slate800 };
    case "PENDING":
    default:
      return { bg: BRAND.sun300, fg: BRAND.slate900 };
  }
}

type EmailBlock =
  | { type: "p"; text: string; muted?: boolean }
  | { type: "lead"; text: string }
  | { type: "period"; text: string }
  | { type: "status"; status: string; label: string }
  | { type: "kv"; rows: Array<{ label: string; value: string }> }
  | { type: "cta"; href: string; label: string }
  | { type: "ownerNotice"; owner: OwnerContact };

function ownerContactLines(owner: OwnerContact, locale: UiLocale = "fr"): string[] {
  const copy = mailCopy(locale);
  const lines = [copy.directContact, "", `${copy.ownerCoords} :`];
  if (owner.ownerName) lines.push(`${copy.name} : ${owner.ownerName}`);
  if (owner.phone) lines.push(`${copy.phone} : ${owner.phone}`);
  if (owner.publicEmail) lines.push(`${copy.email} : ${owner.publicEmail}`);
  if (owner.address) lines.push(`${copy.address} : ${owner.address}`);
  if (!owner.ownerName && !owner.phone && !owner.publicEmail && !owner.address) {
    lines.push(copy.ownerMissing);
  }
  lines.push("", copy.noReply);
  return lines;
}

function ownerNoticeBlocks(owner: OwnerContact): EmailBlock[] {
  return [{ type: "ownerNotice", owner }];
}

function tenantLocale(payload: { locale?: UiLocale }): UiLocale {
  return parseUiLocale(payload.locale);
}

/** HTML e-mail aux couleurs / typo de l’appli (inline, compatible clients mail). */
function renderBrandedEmail(opts: {
  preheader?: string;
  title: string;
  brandName?: string;
  blocks: EmailBlock[];
  footerNote?: string;
  locale?: UiLocale;
}): string {
  const locale = opts.locale ?? "fr";
  const copy = mailCopy(locale);
  const brandName = opts.brandName?.trim() || "balaruc.fr";
  const preheader = opts.preheader
    ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">${escapeHtml(opts.preheader)}</div>`
    : "";

  const bodyHtml = opts.blocks
    .map((b) => {
      if (b.type === "p") {
        return `<p style="margin:0 0 14px;font-family:${FONT_SANS};font-size:15px;line-height:1.55;font-weight:${
          b.muted ? "500" : "600"
        };color:${b.muted ? BRAND.slate600 : BRAND.slate800}">${escapeHtml(b.text)}</p>`;
      }
      if (b.type === "lead") {
        return `<p style="margin:0 0 18px;font-family:${FONT_SANS};font-size:16px;line-height:1.55;font-weight:600;color:${BRAND.water900}">${escapeHtml(
          b.text
        )}</p>`;
      }
      if (b.type === "period") {
        return `<div style="margin:0 0 18px;padding:14px 16px;border-radius:16px;border:1px solid ${BRAND.water200};background:linear-gradient(135deg,${BRAND.water50} 0%,${BRAND.sun50} 100%);">
          <div style="font-family:${FONT_SANS};font-size:11px;font-weight:800;letter-spacing:0.04em;text-transform:uppercase;color:${BRAND.water700};margin:0 0 6px">${escapeHtml(copy.stay)}</div>
          <div style="font-family:${FONT_SERIF};font-size:17px;line-height:1.4;font-weight:700;color:${BRAND.slate800}">${escapeHtml(
            b.text
          )}</div>
        </div>`;
      }
      if (b.type === "status") {
        const c = statusBadgeColors(b.status);
        return `<p style="margin:0 0 18px;font-family:${FONT_SANS};font-size:14px;font-weight:600;color:${BRAND.slate700}">
          ${escapeHtml(copy.status)}&nbsp;:
          <span style="display:inline-block;margin-left:6px;padding:4px 12px;border-radius:999px;background:${c.bg};color:${c.fg};font-size:12px;font-weight:800;letter-spacing:0.02em">${escapeHtml(
            b.label
          )}</span>
        </p>`;
      }
      if (b.type === "kv") {
        const rows = b.rows
          .map(
            (r) => `<tr>
              <td style="padding:8px 0;font-family:${FONT_SANS};font-size:13px;font-weight:700;color:${BRAND.slate600};width:34%;vertical-align:top">${escapeHtml(
                r.label
              )}</td>
              <td style="padding:8px 0;font-family:${FONT_SANS};font-size:14px;font-weight:600;color:${BRAND.slate900};vertical-align:top">${escapeHtml(
                r.value
              )}</td>
            </tr>`
          )
          .join("");
        return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 18px;border-collapse:collapse">${rows}</table>`;
      }
      if (b.type === "ownerNotice") {
        const o = b.owner;
        const rows: string[] = [];
        if (o.ownerName) {
          rows.push(
            `<tr><td style="padding:6px 0;font-family:${FONT_SANS};font-size:13px;font-weight:700;color:${BRAND.slate600};width:34%">${escapeHtml(copy.name)}</td><td style="padding:6px 0;font-family:${FONT_SANS};font-size:14px;font-weight:700;color:${BRAND.slate900}">${escapeHtml(
              o.ownerName
            )}</td></tr>`
          );
        }
        if (o.phone) {
          const tel = o.phone.replace(/\s/g, "");
          rows.push(
            `<tr><td style="padding:6px 0;font-family:${FONT_SANS};font-size:13px;font-weight:700;color:${BRAND.slate600}">${escapeHtml(copy.phone)}</td><td style="padding:6px 0;font-family:${FONT_SANS};font-size:14px;font-weight:700"><a href="tel:${escapeHtml(
              tel
            )}" style="color:${BRAND.water700};text-decoration:underline">${escapeHtml(o.phone)}</a></td></tr>`
          );
        }
        if (o.publicEmail) {
          rows.push(
            `<tr><td style="padding:6px 0;font-family:${FONT_SANS};font-size:13px;font-weight:700;color:${BRAND.slate600}">${escapeHtml(copy.email)}</td><td style="padding:6px 0;font-family:${FONT_SANS};font-size:14px;font-weight:700"><a href="mailto:${escapeHtml(
              o.publicEmail
            )}" style="color:${BRAND.water700};text-decoration:underline">${escapeHtml(o.publicEmail)}</a></td></tr>`
          );
        }
        if (o.address) {
          rows.push(
            `<tr><td style="padding:6px 0;font-family:${FONT_SANS};font-size:13px;font-weight:700;color:${BRAND.slate600};vertical-align:top">${escapeHtml(copy.address)}</td><td style="padding:6px 0;font-family:${FONT_SANS};font-size:14px;font-weight:600;color:${BRAND.slate900};white-space:pre-wrap">${escapeHtml(
              o.address
            )}</td></tr>`
          );
        }
        if (rows.length === 0) {
          rows.push(
            `<tr><td colspan="2" style="padding:6px 0;font-family:${FONT_SANS};font-size:13px;font-weight:600;color:${BRAND.slate600}">${escapeHtml(copy.ownerMissing)}</td></tr>`
          );
        }
        return `<div style="margin:0 0 18px;padding:16px 16px 14px;border-radius:16px;border:1px solid ${BRAND.sun300};background:${BRAND.sun50};">
          <div style="font-family:${FONT_SANS};font-size:11px;font-weight:800;letter-spacing:0.04em;text-transform:uppercase;color:${BRAND.water700};margin:0 0 8px">${escapeHtml(copy.locationContact)}</div>
          <p style="margin:0 0 12px;font-family:${FONT_SANS};font-size:14px;line-height:1.55;font-weight:600;color:${BRAND.slate800}">${escapeHtml(
            copy.directContact
          )}</p>
          <div style="font-family:${FONT_SANS};font-size:13px;font-weight:800;color:${BRAND.slate700};margin:0 0 6px">${escapeHtml(copy.ownerCoords)}</div>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">${rows.join(
            ""
          )}</table>
          <p style="margin:12px 0 0;font-family:${FONT_SANS};font-size:13px;line-height:1.45;font-weight:700;color:${BRAND.rose600}">${escapeHtml(
            copy.noReply
          )}</p>
        </div>`;
      }
      // cta
      return `<p style="margin:8px 0 0;text-align:center">
        <a href="${escapeHtml(b.href)}" style="display:inline-block;padding:12px 22px;border-radius:12px;background:${BRAND.water600};color:${BRAND.white};font-family:${FONT_SANS};font-size:14px;font-weight:700;text-decoration:none">${escapeHtml(
          b.label
        )}</a>
      </p>`;
    })
    .join("");

  const footer = opts.footerNote
    ? `<p style="margin:22px 0 0;font-family:${FONT_SANS};font-size:12px;line-height:1.45;font-weight:500;color:${BRAND.slate600}">${escapeHtml(
        opts.footerNote
      )}</p>`
    : "";

  return `<!DOCTYPE html>
<html lang="${locale}">
<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /></head>
<body style="margin:0;padding:0;background:${BRAND.water50};">
  ${preheader}
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:linear-gradient(135deg,${BRAND.water50} 0%,${BRAND.sun50} 55%,#e0fbff 100%);padding:28px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;border-collapse:separate;">
          <tr>
            <td style="padding:0 0 16px;text-align:center">
              <div style="font-family:${FONT_SERIF};font-size:26px;line-height:1.25;font-weight:700;letter-spacing:-0.02em;color:${BRAND.slate800}">${escapeHtml(
                brandName
              )}</div>
              <div style="margin-top:6px;font-family:${FONT_SANS};font-size:13px;font-weight:600;color:${BRAND.water700}">${escapeHtml(copy.tagline)}</div>
            </td>
          </tr>
          <tr>
            <td style="background:${BRAND.white};border:1px solid rgba(255,255,255,0.7);border-radius:20px;box-shadow:0 12px 40px rgba(22,78,99,0.12);padding:28px 24px;">
              <div style="height:4px;border-radius:999px;background:linear-gradient(90deg,${BRAND.sun300} 0%,${BRAND.water600} 100%);margin:0 0 20px"></div>
              <h1 style="margin:0 0 16px;font-family:${FONT_SERIF};font-size:22px;line-height:1.3;font-weight:700;letter-spacing:-0.02em;color:${BRAND.slate800}">${escapeHtml(
                opts.title
              )}</h1>
              ${bodyHtml}
              ${footer}
            </td>
          </tr>
          <tr>
            <td style="padding:18px 8px 0;text-align:center;font-family:${FONT_SANS};font-size:11px;font-weight:600;color:${BRAND.slate600};line-height:1.45">
              ${escapeHtml(brandName)} · ${escapeHtml(copy.autoMail)}<br/>
              <span style="color:${BRAND.rose600};font-weight:700">${escapeHtml(copy.noReply)}</span>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export class MailService {
  constructor(
    private readonly mail: MailSender,
    private readonly settings: SettingsRepository
  ) {}

  get enabled() {
    return this.mail.enabled;
  }

  private adminTo() {
    const env = getEnv();
    return (env.MAIL_ADMIN_TO?.trim() || env.ADMIN_EMAIL).toLowerCase();
  }

  private async loadOwnerContact(): Promise<OwnerContact> {
    const row = await (this.settings.findForMail ? this.settings.findForMail() : this.settings.findFirst());
    return {
      studioName: row?.studioName?.trim() || (row ? "Studio des Grenadiers" : "balaruc.fr"),
      ownerName: row?.ownerName?.trim() || null,
      phone: row?.phone?.trim() || null,
      publicEmail: row?.publicEmail?.trim() || null,
      address: row?.address?.trim() || null
    };
  }

  /** Envoi en arrière-plan : ne fait jamais échouer le flux métier. Tout passe par la file, même SMTP coupé. */
  private dispatch(
    label: string,
    fn: (send: (input: SendMailInput) => Promise<void>) => Promise<unknown>,
    event?: string,
    opts: MailSendOptions = {}
  ) {
    const send = (input: SendMailInput) => sendWithOutbox(this.mail, label, input, event, opts);
    trackDispatch(
      fn(send).catch(async (err) => {
        if (err instanceof Error && err.message === "MAIL_QUEUE_FULL") return;
        logMailFailure(label, err);
        await alertLostMail(label, err, event).catch(() => {});
      })
    );
  }

  retryOutbox(now = new Date()) {
    return retryQueuedMails(this.mail, now);
  }

  notifyBookingCreated(payload: BookingMailPayload) {
    this.dispatch("booking-created-admin", (send) => this.sendAdminNewBooking(payload, send), payload.bookingId);
    this.dispatch("booking-created-guest", (send) => this.sendGuestBookingAck(payload, send), payload.bookingId);
  }

  notifyBookingStatusChanged(payload: BookingMailPayload) {
    this.dispatch("booking-status-guest", (send) => this.sendGuestStatusUpdate(payload, send), `${payload.bookingId}:${payload.status}`);
  }

  notifyNotice(input: Notice) {
    this.dispatch("notice", (send) => send(this.noticeMessage(input)), input.event, { dedupeMs: input.dedupeMs });
  }

  sendAdminNotice(subject: string, text: string, event?: string) {
    return this.sendNotice({ to: this.adminTo(), subject, text, event });
  }

  private noticeMessage(input: { to: string; name?: string | null; subject: string; text: string; locale?: UiLocale }): SendMailInput {
    const copy = mailCopy(parseUiLocale(input.locale));
    const hello = copy.hello(input.name);
    return {
      to: [{ email: input.to, name: input.name ?? undefined }],
      subject: input.subject,
      text: `${hello}\n\n${input.text}\n\nbalaruc.fr`,
      html: `<p>${escapeHtml(hello)}</p><p>${escapeHtml(input.text).replace(/\n/g, "<br/>")}</p><p>balaruc.fr</p>`
    };
  }

  /** Vrai seulement si l’envoi est confirmé. */
  async sendNotice(input: Notice): Promise<boolean> {
    return sendConfirmed(this.mail, "notice-confirmed", this.noticeMessage(input), input.event, { dedupeMs: input.dedupeMs });
  }

  /** Contre-proposition admin : dates proposées + message, sans changer la demande. */
  async sendCounterProposal(
    payload: BookingMailPayload & { proposedStart: Date; proposedEnd: Date; message: string; event?: string }
  ): Promise<void> {
    const owner = await this.loadOwnerContact();
    const locale = tenantLocale(payload);
    const copy = mailCopy(locale);
    const requested = formatStayPeriod(locale, payload.startDate, payload.endDate);
    const proposed = formatStayPeriod(locale, payload.proposedStart, payload.proposedEnd);
    const subject = copy.counterSubject(proposed);
    const hello = copy.hello(payload.guestName);
    const text = [
      hello,
      "",
      copy.counterText,
      `${copy.yourRequest} : ${requested}.`,
      `${copy.proposal} : ${proposed}.`,
      "",
      payload.message.trim(),
      "",
      copy.counterPending,
      "",
      ...ownerContactLines(owner, locale),
      "",
      owner.studioName
    ].join("\n");
    const html = renderBrandedEmail({
      preheader: `${copy.counterTitle} — ${proposed}`,
      title: copy.counterTitle,
      brandName: owner.studioName,
      locale,
      blocks: [
        {
          type: "lead",
          text: copy.counterLead(hello)
        },
        {
          type: "kv",
          rows: [
            { label: copy.yourRequest, value: requested },
            { label: copy.proposal, value: proposed },
            { label: copy.message, value: payload.message.trim() }
          ]
        },
        {
          type: "p",
          text: copy.counterPending,
          muted: true
        },
        ...ownerNoticeBlocks(owner)
      ],
      footerNote: owner.studioName
    });
    await sendDirect(this.mail, "counter-proposal", [{
      to: [{ email: payload.guestEmail, name: payload.guestName ?? undefined }],
      subject,
      text,
      html
    }], payload.event, { dedupeMs: 60 * 60_000 });
  }

  /** Confirme le compte : uniquement un lien à usage unique pour choisir le mot de passe. */
  async sendAccountConfirmation(payload: {
    to: string;
    name: string;
    setupUrl: string | null;
    event?: string;
  }): Promise<void> {
    const owner = await this.loadOwnerContact();
    const loginUrl = `${getPrimaryAppOrigin()}/connexion`;
    const greeting = payload.name.trim() ? `Bonjour ${payload.name.trim()},` : "Bonjour,";
    const rows = [{ label: "Identifiant", value: payload.to }];
    const access = payload.setupUrl
      ? "Choisissez votre mot de passe avec le lien ci-dessous. Il est personnel, à usage unique, et expire."
      : "Le mot de passe déjà choisi reste valable.";
    const text = [
      greeting,
      "",
      "Un compte a été créé pour vous sur l’application.",
      `Identifiant : ${payload.to}`,
      "",
      access,
      ...(payload.setupUrl ? [`Choisir mon mot de passe : ${payload.setupUrl}`] : []),
      `Connexion : ${loginUrl}`,
      "",
      owner.studioName
    ].join("\n");
    const html = renderBrandedEmail({
      preheader: "Votre compte est créé",
      title: "Votre compte est créé",
      brandName: owner.studioName,
      blocks: [
        { type: "lead", text: `${greeting} un compte a été créé pour vous.` },
        { type: "kv", rows },
        { type: "p", text: access },
        ...(payload.setupUrl ? [{ type: "cta" as const, href: payload.setupUrl, label: "Choisir mon mot de passe" }] : []),
        { type: "p", text: `Sinon, connectez-vous ici : ${loginUrl}`, muted: true },
        { type: "cta", href: loginUrl, label: "Se connecter" }
      ],
      footerNote: owner.studioName
    });
    await sendDirect(this.mail, "account-confirmation", [{
      to: [{ email: payload.to, name: payload.name.trim() || undefined }],
      subject: "Votre compte est créé",
      text,
      html
    }], payload.event);
  }

  /** Lien à usage unique pour activer un compte invité. */
  async sendGuestAccountClaim(payload: { to: string; name: string; setupUrl: string; locale?: UiLocale; event?: string }): Promise<void> {
    const owner = await this.loadOwnerContact();
    const locale = parseUiLocale(payload.locale);
    const copy = mailCopy(locale);
    const greeting = copy.hello(payload.name);
    const text = [
      greeting,
      "",
      copy.claimBody,
      copy.claimChoose,
      payload.setupUrl,
      "",
      copy.claimExpire,
      copy.claimIgnore,
      "",
      owner.studioName
    ].join("\n");
    const html = renderBrandedEmail({
      preheader: copy.claimTitle,
      title: copy.claimTitle,
      brandName: owner.studioName,
      locale,
      blocks: [
        { type: "lead", text: copy.claimLead(greeting) },
        { type: "cta", href: payload.setupUrl, label: copy.claimCta },
        { type: "p", text: copy.claimExpire, muted: true },
        { type: "p", text: copy.claimIgnore, muted: true }
      ],
      footerNote: owner.studioName
    });
    await sendDirect(this.mail, "guest-claim", [{
      to: [{ email: payload.to, name: payload.name.trim() || undefined }],
      subject: copy.claimSubject,
      text,
      html
    }], payload.event);
  }

  /** Lien pour choisir un nouveau mot de passe (oubli / reset). */
  async sendPasswordReset(payload: { to: string; name: string; resetUrl: string; locale?: UiLocale; event?: string }): Promise<void> {
    const owner = await this.loadOwnerContact();
    const locale = parseUiLocale(payload.locale);
    const copy = mailCopy(locale);
    const greeting = copy.hello(payload.name);
    const text = [
      greeting,
      "",
      copy.resetLead(greeting),
      copy.resetIgnore,
      "",
      `${copy.resetCta} : ${payload.resetUrl}`,
      "",
      copy.resetExpire,
      "",
      owner.studioName
    ].join("\n");
    const html = renderBrandedEmail({
      preheader: copy.resetSubject,
      title: copy.resetTitle,
      brandName: owner.studioName,
      locale,
      blocks: [
        { type: "lead", text: copy.resetLead(greeting) },
        { type: "p", text: copy.resetIgnore },
        { type: "cta", href: payload.resetUrl, label: copy.resetCta },
        { type: "p", text: copy.resetExpire, muted: true }
      ],
      footerNote: owner.studioName
    });
    await sendDirect(this.mail, "password-reset", [{
      to: [{ email: payload.to, name: payload.name.trim() || undefined }],
      subject: copy.resetSubject,
      text,
      html
    }], payload.event);
  }

  /** Quittance ou reçu, tel qu’établi par l’admin, envoyé au locataire. */
  async sendQuittance(payload: QuittanceMailPayload): Promise<void> {
    const owner = await this.loadOwnerContact();
    const dueCents = payload.rentCents + payload.chargesCents;
    const fullPayment = payload.receivedCents >= dueCents;
    const title = fullPayment ? "Quittance de loyer" : "Reçu de loyer";
    const period = `Du ${formatYmdLong(payload.periodFrom)} au ${formatYmdLong(payload.periodTo)}`;
    const feesSum = payload.feeLines.reduce((sum, fee) => sum + fee.priceCents, 0);
    const showFees = payload.feeLines.length > 0 && feesSum === payload.chargesCents;
    const withProof = Boolean(payload.platformProof?.image && payload.platformProof.image.byteLength > 8);
    const rows: Array<{ label: string; value: string }> = [
      { label: "Bailleur", value: [payload.bailleurName, payload.bailleurAddress, payload.bailleurPhone, payload.bailleurEmail].filter(Boolean).join(" · ") },
      { label: "Locataire", value: payload.occupants?.length
        ? payload.occupants.map((person) => [person.name, person.address?.trim()].filter(Boolean).join(" — ")).join(" · ")
        : [payload.tenantName, payload.tenantAddress?.trim()].filter(Boolean).join(" — ") },
      { label: "Logement loué", value: payload.logement },
      { label: "Période", value: period }
    ];
    if (!withProof) {
      rows.push(
        { label: "Loyer hors charges", value: `${formatEuro(payload.rentCents)} €` },
        { label: "Provisions pour charges", value: `${formatEuro(payload.chargesCents)} €` }
      );
      if (showFees) {
        for (const fee of payload.feeLines) {
          rows.push({ label: `dont ${fee.label}`, value: `${formatEuro(fee.priceCents)} €` });
        }
      }
      rows.push(
        { label: "Total dû", value: `${formatEuro(dueCents)} €` },
        { label: "Somme reçue", value: `${formatEuro(payload.receivedCents)} €` }
      );
      if (!fullPayment) {
        rows.push({ label: "Solde restant dû", value: `${formatEuro(dueCents - payload.receivedCents)} €` });
      }
    }

    const platform = payload.platform?.trim() || payload.platformProof?.platform?.trim() || "";
    const declaration = platform
      ? `Je soussigné(e) ${payload.bailleurName}, bailleur du logement désigné ci-dessus, déclare avoir loué le logement ci-dessus dans la période mentionnée ci-dessus, selon les modalités de la plateforme ${platform}.`
      : fullPayment
        ? `Je soussigné(e) ${payload.bailleurName}, bailleur du logement désigné ci-dessus, déclare avoir reçu de ${payload.tenantName} la somme de ${eurosToLetters(payload.receivedCents)} (${formatEuro(payload.receivedCents)} €) au titre du loyer et des charges pour la période indiquée, et lui en donne quittance, sous réserve de tous mes droits.`
        : `Je soussigné(e) ${payload.bailleurName}, bailleur du logement désigné ci-dessus, déclare avoir reçu de ${payload.tenantName} la somme de ${eurosToLetters(payload.receivedCents)} (${formatEuro(payload.receivedCents)} €) à valoir sur le loyer et les charges de la période indiquée.`;
    const reserve = fullPayment
      ? "Cette quittance ne présume pas du paiement des termes antérieurs et ne vaut pas titre définitif."
      : "Le présent document est un reçu, et non une quittance : le loyer et les charges de la période ne sont pas intégralement payés.";
    const payment = platform
      ? `Paiement reçu selon les modalités de la plateforme ${platform}.`
      : `Paiement reçu le ${formatYmdLong(payload.paymentDate)} par ${payload.paymentMethod.toLocaleLowerCase("fr-FR")}.`;
    const doneAt = `Fait à ${payload.place}, le ${formatYmdLong(payload.issueDate)}.`;
    const subject = `${title} — ${period}`;
    const pdf = await renderQuittancePdf(payload);
    const filename = `${fullPayment ? "quittance" : "recu"}-loyer.pdf`;
    const helloForTenant = (name: string) =>
      `Bonjour${name ? ` ${name}` : ""}, le propriétaire vous adresse votre ${fullPayment ? "quittance" : "reçu"} de loyer.`;
    const recipients = [
      {
        email: payload.to,
        name: payload.guestName || payload.tenantName,
        hello: helloForTenant(payload.guestName || "")
      },
      ...(payload.alsoTo ?? [])
        .filter((person) => person.email.trim().toLowerCase() !== payload.to.trim().toLowerCase())
        .map((person) => ({
          email: person.email,
          name: person.name,
          hello: helloForTenant(person.name)
        })),
      ...(payload.copies ?? []).map((copy) => ({
        email: copy.email,
        name: copy.name,
        hello: `Bonjour${copy.name ? ` ${copy.name}` : ""}, voici la copie de la ${fullPayment ? "quittance" : "du reçu"} de loyer adressée à ${payload.tenantName}.`
      }))
    ];
    const batch: SendMailInput[] = [];
    const events: string[] = [];
    // Empreinte de tout ce qui est rendu : un rejeu identique dans l’heure
    // glissante ne renvoie pas, tout changement (signature, adresse, copie,
    // image plateforme, coordonnées) produit un nouvel envoi. Par
    // destinataire, pour qu’une copie ajoutée ne renvoie pas au locataire.
    const fingerprint = keyedHash(
      "quittance-replay",
      JSON.stringify({
        bailleurName: payload.bailleurName,
        bailleurAddress: payload.bailleurAddress,
        bailleurPhone: payload.bailleurPhone,
        bailleurEmail: payload.bailleurEmail,
        tenantName: payload.tenantName,
        tenantAddress: payload.tenantAddress ?? null,
        logement: payload.logement,
        periodFrom: payload.periodFrom,
        periodTo: payload.periodTo,
        rentCents: payload.rentCents,
        chargesCents: payload.chargesCents,
        receivedCents: payload.receivedCents,
        paymentDate: payload.paymentDate,
        paymentMethod: payload.paymentMethod,
        place: payload.place,
        issueDate: payload.issueDate,
        feeLines: payload.feeLines,
        occupants: payload.occupants ?? null,
        platform: payload.platform ?? null,
        furnishedTourism: payload.furnishedTourism ?? null,
        signatures: (payload.signatures ?? []).map((sig) => ({
          caption: sig.caption,
          role: sig.role,
          png: sig.png && sig.png.byteLength > 0 ? sha256(Buffer.from(sig.png).toString("base64")) : null
        })),
        platformProof: payload.platformProof
          ? { platform: payload.platformProof.platform, image: sha256(payload.platformProof.image.toString("base64")) }
          : null,
        extraAttachments: (payload.extraAttachments ?? []).map((a) => ({
          filename: a.filename,
          contentType: a.contentType,
          content: sha256(a.content.toString("base64"))
        })),
        ownerContact: owner
      })
    );
    for (const recipient of uniqueRecipients(recipients)) {
      events.push(
        `quittance:${keyedHash("quittance-recipient", JSON.stringify({ fingerprint, email: recipient.email.trim().toLowerCase(), name: recipient.name, hello: recipient.hello }))}`
      );
      const text = [
        recipient.hello,
        "",
        title.toUpperCase(),
        ...rows.map((row) => `${row.label} : ${row.value}`),
        "",
        declaration,
        reserve,
        payment,
        doneAt,
        "",
        "La quittance est jointe à ce message en PDF.",
        ...(payload.extraAttachments?.length ? ["D'autres pièces jointes accompagnent ce message."] : []),
        ...(payload.furnishedTourism ? [] : ["Document établi conformément à l’article 21 de la loi n° 89-462 du 6 juillet 1989."]),
        "",
        ...ownerContactLines(owner),
        "",
        owner.studioName
      ].join("\n");
      const html = renderBrandedEmail({
        preheader: `${title} — ${period}`,
        title,
        brandName: owner.studioName,
        blocks: [
          { type: "lead", text: recipient.hello },
          { type: "kv", rows },
          { type: "p", text: declaration },
          { type: "p", text: reserve },
          { type: "p", text: payment },
          { type: "p", text: doneAt },
          {
            type: "p",
            text: payload.extraAttachments?.length
              ? "La quittance et les autres pièces jointes accompagnent ce message."
              : "La quittance est jointe à ce message en PDF.",
            muted: true
          },
          ...ownerNoticeBlocks(owner)
        ],
        footerNote: owner.studioName
      });
      batch.push({
        to: [{ email: recipient.email, name: recipient.name || undefined }],
        subject,
        text,
        html,
        attachments: [
          { filename, content: pdf, contentType: "application/pdf" },
          ...(payload.extraAttachments ?? [])
        ]
      });
    }
    await sendDirect(this.mail, "quittance", batch, events, { dedupeMs: 60 * 60_000 });
  }

  /** Envoi synchrone (action admin) — accepté dès la mise en file. */
  async sendBookingEmailToGuest(payload: BookingMailPayload): Promise<void> {
    await this.sendGuestBookingNotice(payload);
  }

  private async sendAdminNewBooking(p: BookingMailPayload, send: (input: SendMailInput) => Promise<void>) {
    const period = formatStayPeriodFr(p.startDate, p.endDate);
    const subject = `[Réservation] Nouvelle demande ${period}`;
    const adminUrl = `${getPrimaryAppOrigin()}/admin/calendrier`;
    const text = [
      "Nouvelle demande de réservation",
      `Statut: ${p.status}`,
      `Période: ${period}`,
      `Nom: ${p.guestName ?? "-"}`,
      `Email: ${p.guestEmail}`,
      `Téléphone: ${p.guestPhone ?? "-"}`,
      `Notes: ${p.notes?.trim() || "-"}`,
      `Équipement: ${p.equipment?.trim() || "-"}`,
      `Frais annexes: ${((p.ancillaryTotalCents ?? 0) / 100).toFixed(2)} €`,
      `Id: ${p.bookingId}`,
      "",
      `Admin: ${adminUrl}`,
      "",
      "Ne pas répondre via ce mail."
    ].join("\n");
    const html = renderBrandedEmail({
      preheader: `Nouvelle demande ${period}`,
      title: "Nouvelle demande de réservation",
      blocks: [
        { type: "period", text: period },
        { type: "status", status: p.status, label: statusLabelFr(p.status) },
        {
          type: "kv",
          rows: [
            { label: "Nom", value: p.guestName?.trim() || "-" },
            { label: "Email", value: p.guestEmail },
            { label: "Téléphone", value: p.guestPhone?.trim() || "-" },
            { label: "Notes", value: p.notes?.trim() || "-" },
            { label: "Équipement", value: p.equipment?.trim() || "-" },
            { label: "Frais annexes", value: `${((p.ancillaryTotalCents ?? 0) / 100).toFixed(2)} €` },
            { label: "Réf.", value: p.bookingId }
          ]
        },
        { type: "cta", href: adminUrl, label: "Ouvrir le calendrier admin" },
        { type: "p", text: "Ne pas répondre via ce mail.", muted: true }
      ]
    });
    await send({
      to: [{ email: this.adminTo() }],
      subject,
      text,
      html
    });
  }

  private async sendGuestBookingAck(p: BookingMailPayload, send: (input: SendMailInput) => Promise<void>) {
    const owner = await this.loadOwnerContact();
    const locale = tenantLocale(p);
    const copy = mailCopy(locale);
    const period = formatStayPeriod(locale, p.startDate, p.endDate);
    const subject = copy.ackSubject(period);
    const hello = copy.hello(p.guestName);
    const text = [
      hello,
      "",
      copy.ackText,
      `${copy.stay} ${period}.`,
      `${copy.status} : ${statusLabel(locale, p.status)}`,
      "",
      ...ownerContactLines(owner, locale),
      "",
      owner.studioName
    ].join("\n");
    const html = renderBrandedEmail({
      preheader: copy.ackPreheader(period),
      title: copy.ackTitle,
      brandName: owner.studioName,
      locale,
      blocks: [
        {
          type: "lead",
          text: copy.ackLead(hello)
        },
        { type: "period", text: period },
        { type: "status", status: p.status, label: statusLabel(locale, p.status) },
        ...ownerNoticeBlocks(owner)
      ],
      footerNote: owner.studioName
    });
    await send({
      to: [{ email: p.guestEmail, name: p.guestName ?? undefined }],
      subject,
      text,
      html
    });
  }

  private async sendGuestStatusUpdate(p: BookingMailPayload, send: (input: SendMailInput) => Promise<void>) {
    const owner = await this.loadOwnerContact();
    const locale = tenantLocale(p);
    const copy = mailCopy(locale);
    const period = formatStayPeriod(locale, p.startDate, p.endDate);
    const label = statusLabel(locale, p.status);
    const subject = copy.statusSubject(label, period);
    const hello = copy.hello(p.guestName);
    const text = [
      hello,
      "",
      copy.statusText(period, label),
      "",
      ...ownerContactLines(owner, locale),
      "",
      owner.studioName
    ].join("\n");
    const html = renderBrandedEmail({
      preheader: copy.statusSubject(label, period),
      title: copy.statusSubject(label, period),
      brandName: owner.studioName,
      locale,
      blocks: [
        {
          type: "lead",
          text: copy.statusLead(hello, label)
        },
        { type: "period", text: period },
        { type: "status", status: p.status, label },
        ...ownerNoticeBlocks(owner)
      ],
      footerNote: owner.studioName
    });
    await send({
      to: [{ email: p.guestEmail, name: p.guestName ?? undefined }],
      subject,
      text,
      html
    });
  }

  /** Mail récapitulatif (déclenché manuellement depuis l’admin). */
  private async sendGuestBookingNotice(p: BookingMailPayload) {
    const owner = await this.loadOwnerContact();
    const locale = tenantLocale(p);
    const copy = mailCopy(locale);
    const guestLabel = p.guestName?.trim() || p.guestEmail;

    const recipients = [
      {
        email: p.guestEmail,
        name: p.guestName?.trim() || "",
        hello: copy.noticeHello(p.guestName),
        locale
      },
      ...(p.copies ?? []).map((item) => ({
        email: item.email,
        name: item.name,
        hello: `Bonjour${item.name ? ` ${item.name}` : ""}, voici la copie du récapitulatif de réservation adressé à ${guestLabel}.`,
        locale: "fr" as UiLocale
      }))
    ];
    const batch: SendMailInput[] = [];

    for (const recipient of uniqueRecipients(recipients)) {
      const recipientCopy = mailCopy(recipient.locale);
      const text = [
        recipient.hello,
        "",
        `${recipientCopy.stay} ${formatStayPeriod(recipient.locale, p.startDate, p.endDate)}.`,
        `${recipientCopy.status} : ${statusLabel(recipient.locale, p.status)}`,
        p.notes?.trim() ? `${recipientCopy.message} : ${p.notes.trim()}` : null,
        p.equipment?.trim() ? `${recipientCopy.equipment} : ${p.equipment.trim()}` : null,
        "",
        ...ownerContactLines(owner, recipient.locale),
        "",
        owner.studioName
      ]
        .filter((line) => line !== null)
        .join("\n");
      const html = renderBrandedEmail({
        preheader: `${recipientCopy.noticeTitle} — ${formatStayPeriod(recipient.locale, p.startDate, p.endDate)}`,
        title: recipientCopy.noticeTitle,
        brandName: owner.studioName,
        locale: recipient.locale,
        blocks: [
          { type: "lead", text: recipient.hello },
          { type: "period", text: formatStayPeriod(recipient.locale, p.startDate, p.endDate) },
          { type: "status", status: p.status, label: statusLabel(recipient.locale, p.status) },
          ...(p.notes?.trim() || p.equipment?.trim()
            ? [
                {
                  type: "kv" as const,
                  rows: [
                    ...(p.notes?.trim() ? [{ label: recipientCopy.message, value: p.notes.trim() }] : []),
                    ...(p.equipment?.trim() ? [{ label: recipientCopy.equipment, value: p.equipment.trim() }] : [])
                  ]
                }
              ]
            : []),
          ...ownerNoticeBlocks(owner)
        ],
        footerNote: owner.studioName
      });
      batch.push({
        to: [{ email: recipient.email, name: recipient.name || undefined }],
        subject: recipientCopy.noticeSubject(statusLabel(recipient.locale, p.status), formatStayPeriod(recipient.locale, p.startDate, p.endDate)),
        text,
        html
      });
    }
    await sendDirect(this.mail, "booking-notice", batch);
  }
}
