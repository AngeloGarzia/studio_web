import nodemailer from "nodemailer";
import type { Transporter } from "nodemailer";
import { getEnv } from "../config/env.js";

export type MailAddress = { email: string; name?: string };

export type SendMailInput = {
  to: MailAddress[];
  subject: string;
  html: string;
  text: string;
  replyTo?: MailAddress;
  /** Stable d’un essai à l’autre pour un même événement. */
  messageId?: string;
  attachments?: Array<{ filename: string; content: Buffer; contentType: string }>;
};

/** Abstraction envoi email — SMTP (Brevo) derrière cette interface. */
export interface MailSender {
  readonly enabled: boolean;
  send(input: SendMailInput): Promise<void>;
}

const oneLine = (v: string) => v.replace(/[\r\n\t]+/g, " ").trim();

export function isValidMailAddress(email: string): boolean {
  return email.length <= 254 && /^[^\s@<>",;:()[\]\\]+@[^\s@<>",;:()[\]\\]+\.[^\s@<>",;:()[\]\\]+$/.test(email);
}

function smtpAddress(a: MailAddress) {
  const address = a.email.trim();
  if (!isValidMailAddress(address)) throw new Error("MAIL_INVALID_RECIPIENT");
  return { address, name: oneLine(a.name ?? "").replace(/["<>]/g, "").trim() };
}

export function buildSmtpMessage(from: MailAddress, input: SendMailInput) {
  if (input.to.length === 0) throw new Error("MAIL_INVALID_RECIPIENT");
  return {
    from: smtpAddress(from),
    to: input.to.map(smtpAddress),
    subject: oneLine(input.subject),
    text: input.text,
    html: input.html,
    attachments: input.attachments?.map((file) => ({
      filename: file.filename,
      content: file.content,
      contentType: file.contentType
    })),
    ...(input.messageId ? { messageId: input.messageId } : {}),
    ...(input.replyTo ? { replyTo: smtpAddress(input.replyTo) } : {})
  };
}

class NoopMailSender implements MailSender {
  readonly enabled = false;
  async send(_input: SendMailInput): Promise<void> {
    // no-op (SMTP non configuré)
  }
}

class SmtpMailSender implements MailSender {
  readonly enabled = true;
  private readonly transporter: Transporter;
  private readonly from: MailAddress;

  constructor(opts: {
    host: string;
    port: number;
    user: string;
    pass: string;
    from: MailAddress;
  }) {
    this.from = opts.from;
    this.transporter = nodemailer.createTransport({
      host: opts.host,
      port: opts.port,
      secure: opts.port === 465,
      connectionTimeout: 12_000,
      greetingTimeout: 12_000,
      socketTimeout: 20_000,
      auth: {
        user: opts.user,
        pass: opts.pass
      }
    });
  }

  async send(input: SendMailInput): Promise<void> {
    const message = buildSmtpMessage(this.from, input);
    try {
      await this.transporter.sendMail(message);
    } catch (error) {
      // Un seul retry pour les coupures réseau courtes — pas pour les timeouts (sinon attente x2).
      if (!retryableMailError(error)) throw error;
      await this.transporter.sendMail(message);
    }
  }
}

function retryableMailError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = "code" in error ? String(error.code) : "";
  if (["ECONNRESET", "EPIPE"].includes(code)) return true;
  const responseCode = "responseCode" in error ? Number(error.responseCode) : 0;
  return responseCode === 421 || responseCode === 454;
}

function emptyToUndef(v: string | undefined): string | undefined {
  const t = v?.trim();
  return t ? t : undefined;
}

export function createMailSender(): MailSender {
  const env = getEnv();
  const host = emptyToUndef(env.MAIL_HOST);
  const user = emptyToUndef(env.MAIL_USERNAME);
  const pass = emptyToUndef(env.MAIL_PASSWORD);
  const port = env.MAIL_PORT ?? 587;
  const sender = emptyToUndef(env.MAIL_SENDER) ?? emptyToUndef(env.MAIL_FROM_EMAIL);

  if (!host || !user || !pass) {
    console.warn("[mail] SMTP désactivé (MAIL_HOST / MAIL_USERNAME / MAIL_PASSWORD manquants)");
    return new NoopMailSender();
  }
  if (!sender) {
    console.warn("[mail] SMTP désactivé (MAIL_SENDER manquant — email vérifié dans Brevo)");
    return new NoopMailSender();
  }

  console.log(`[mail] SMTP prêt → ${host}:${port} (sender ${sender})`);
  return new SmtpMailSender({
    host,
    port,
    user,
    pass,
    from: {
      email: sender,
      name: emptyToUndef(env.MAIL_FROM_NAME) || "balaruc.fr"
    }
  });
}
