import type { UiLocale } from "../../shared/uiLocale.js";

type Copy = {
  hello: (name?: string | null) => string;
  stay: string;
  status: string;
  name: string;
  phone: string;
  email: string;
  address: string;
  ownerCoords: string;
  ownerMissing: string;
  locationContact: string;
  directContact: string;
  noReply: string;
  autoMail: string;
  tagline: string;
  ackSubject: (period: string) => string;
  ackLead: (hello: string) => string;
  ackTitle: string;
  ackPreheader: (period: string) => string;
  ackText: string;
  statusSubject: (label: string, period: string) => string;
  statusLead: (hello: string, label: string) => string;
  statusText: (period: string, label: string) => string;
  noticeSubject: (label: string, period: string) => string;
  noticeTitle: string;
  noticeHello: (name: string | null | undefined) => string;
  noticeCopy: (name: string | null | undefined, guest: string) => string;
  message: string;
  equipment: string;
  counterSubject: (period: string) => string;
  counterTitle: string;
  counterLead: (hello: string) => string;
  yourRequest: string;
  proposal: string;
  counterPending: string;
  counterText: string;
  codeSubject: string;
  codeText: (code: string) => string;
  claimBody: string;
  claimChoose: string;
  claimSubject: string;
  claimTitle: string;
  claimLead: (hello: string) => string;
  claimCta: string;
  claimExpire: string;
  claimIgnore: string;
  resetSubject: string;
  resetTitle: string;
  resetLead: (hello: string) => string;
  resetIgnore: string;
  resetCta: string;
  resetExpire: string;
  chatSubject: string;
  chatText: string;
  expiredSubject: string;
  expiredText: string;
  confirmedSubject: string;
  confirmedText: (url: string) => string;
  priceSubject: string;
  priceText: (euros: string, message: string, url?: string) => string;
  confirmed: string;
  cancelled: string;
  pending: string;
  periodSameYear: (from: string, to: string) => string;
  periodCrossYear: (from: string, to: string) => string;
};

const fr: Copy = {
  hello: (name) => (name?.trim() ? `Bonjour ${name.trim()},` : "Bonjour,"),
  stay: "Séjour",
  status: "Statut",
  name: "Nom",
  phone: "Téléphone",
  email: "E-mail",
  address: "Adresse",
  ownerCoords: "Coordonnées du propriétaire",
  ownerMissing: "Coordonnées non renseignées — répondez à cet e-mail pour joindre le propriétaire.",
  locationContact: "Location & contact",
  directContact:
    "Important : ce site / cette application ne loue pas directement le logement. Pour organiser ou finaliser votre séjour, vous devez contacter directement le propriétaire.",
  noReply: "Ne pas répondre via ce mail — utilisez les coordonnées du propriétaire ci-dessus.",
  autoMail: "Cet e-mail est envoyé automatiquement.",
  tagline: "Balaruc · soleil & eau",
  ackSubject: (period) => `Demande de réservation reçue (${period})`,
  ackLead: (hello) => `${hello} nous avons bien reçu votre demande de réservation.`,
  ackTitle: "Demande bien reçue",
  ackPreheader: (period) => `Demande reçue — ${period}`,
  ackText: "Nous avons bien reçu votre demande de réservation.",
  statusSubject: (label, period) => `Réservation ${label} (${period})`,
  statusLead: (hello, label) => `${hello} votre réservation est désormais ${label}.`,
  statusText: (period, label) => `Votre réservation ${period} est désormais ${label}.`,
  noticeSubject: (label, period) => `Votre réservation — ${label} (${period})`,
  noticeTitle: "Votre réservation",
  noticeHello: (name) => `${fr.hello(name)} voici les informations concernant votre séjour.`,
  noticeCopy: (name, guest) => `${fr.hello(name)} voici la copie du récapitulatif de réservation adressé à ${guest}.`,
  message: "Message",
  equipment: "Équipement",
  counterSubject: (period) => `Contre-proposition pour votre demande (${period})`,
  counterTitle: "Contre-proposition",
  counterLead: (hello) => `${hello} le propriétaire vous propose une autre période pour votre demande.`,
  yourRequest: "Votre demande",
  proposal: "Proposition",
  counterPending: "Votre demande d’origine reste en attente tant qu’elle n’est pas confirmée.",
  counterText: "Le propriétaire vous adresse une contre-proposition pour votre demande de réservation.",
  codeSubject: "Votre code de confirmation",
  codeText: (code) => `Votre code de confirmation est : ${code}\n\nSaisissez-le sur balaruc.fr pour envoyer votre demande de réservation. Il est valable 15 minutes. Ne le communiquez à personne. Si vous n’êtes pas à l’origine de cette demande, ignorez cet e-mail.`,
  claimBody: "Une demande de création de compte a été faite avec cette adresse.",
  claimChoose: "Pour activer l’accès à vos réservations, choisissez votre mot de passe :",
  claimSubject: "Activez votre compte",
  claimTitle: "Activez votre compte",
  claimLead: (hello) => `${hello} une demande de création de compte a été faite avec cette adresse.`,
  claimCta: "Choisir mon mot de passe",
  claimExpire: "Ce lien expire dans 2 heures et ne peut servir qu’une fois.",
  claimIgnore: "Si vous n’êtes pas à l’origine de cette demande, ignorez cet e-mail.",
  resetSubject: "Réinitialisation de mot de passe",
  resetTitle: "Réinitialiser votre mot de passe",
  resetLead: (hello) => `${hello} une demande de réinitialisation a été reçue.`,
  resetIgnore: "Si vous n’êtes pas à l’origine de cette demande, ignorez cet e-mail.",
  resetCta: "Choisir un nouveau mot de passe",
  resetExpire: "Ce lien expire dans 2 heures.",
  chatSubject: "Nouveau message concernant votre séjour",
  chatText: "Vous avez reçu un nouveau message dans la messagerie balaruc.fr.",
  expiredSubject: "Votre demande de réservation a expiré",
  expiredText: "Le propriétaire n’a pas répondu dans les 24 heures. Votre demande a expiré.",
  confirmedSubject: "Votre réservation est confirmée — créez votre compte",
  confirmedText: (url) => `Votre demande est confirmée. Pour activer votre compte client, ouvrez ce lien : ${url}`,
  priceSubject: "Proposition de prix pour votre séjour",
  priceText: (euros, message, url) =>
    `Le propriétaire propose un prix de ${euros} €. ${message} Vous pouvez accepter ou refuser cette proposition${url ? ` en ouvrant ce lien : ${url}` : " depuis votre espace"}.`,
  confirmed: "confirmée",
  cancelled: "annulée",
  pending: "en attente",
  periodSameYear: (from, to) => `du ${from} au ${to}`,
  periodCrossYear: (from, to) => `du ${from} au ${to}`
};

const en: Copy = {
  hello: (name) => (name?.trim() ? `Hello ${name.trim()},` : "Hello,"),
  stay: "Stay",
  status: "Status",
  name: "Name",
  phone: "Phone",
  email: "Email",
  address: "Address",
  ownerCoords: "Owner contact details",
  ownerMissing: "Contact details not provided — reply to this email to reach the owner.",
  locationContact: "Rental & contact",
  directContact:
    "Important: this site / this app does not rent the home directly. To organise or finalise your stay, you must contact the owner directly.",
  noReply: "Do not reply via this email — use the owner contact details above.",
  autoMail: "This email is sent automatically.",
  tagline: "Balaruc · sun & water",
  ackSubject: (period) => `Booking request received (${period})`,
  ackLead: (hello) => `${hello} we have received your booking request.`,
  ackTitle: "Request received",
  ackPreheader: (period) => `Request received — ${period}`,
  ackText: "We have received your booking request.",
  statusSubject: (label, period) => `Booking ${label} (${period})`,
  statusLead: (hello, label) => `${hello} your booking is now ${label}.`,
  statusText: (period, label) => `Your booking ${period} is now ${label}.`,
  noticeSubject: (label, period) => `Your booking — ${label} (${period})`,
  noticeTitle: "Your booking",
  noticeHello: (name) => `${en.hello(name)} here is the information about your stay.`,
  noticeCopy: (name, guest) => `${en.hello(name)} here is a copy of the booking summary sent to ${guest}.`,
  message: "Message",
  equipment: "Equipment",
  counterSubject: (period) => `Counter-proposal for your request (${period})`,
  counterTitle: "Counter-proposal",
  counterLead: (hello) => `${hello} the owner is proposing another period for your request.`,
  yourRequest: "Your request",
  proposal: "Proposal",
  counterPending: "Your original request stays pending until it is confirmed.",
  counterText: "The owner is sending a counter-proposal for your booking request.",
  codeSubject: "Your confirmation code",
  codeText: (code) => `Your confirmation code is: ${code}\n\nEnter it on balaruc.fr to send your booking request. It is valid for 15 minutes. Do not share it with anyone. If you did not make this request, ignore this email.`,
  claimBody: "An account creation request was made with this address.",
  claimChoose: "To activate access to your bookings, choose your password:",
  claimSubject: "Activate your account",
  claimTitle: "Activate your account",
  claimLead: (hello) => `${hello} an account creation request was made with this address.`,
  claimCta: "Choose my password",
  claimExpire: "This link expires in 2 hours and can be used only once.",
  claimIgnore: "If you did not make this request, ignore this email.",
  resetSubject: "Password reset",
  resetTitle: "Reset your password",
  resetLead: (hello) => `${hello} a password reset request was received.`,
  resetIgnore: "If you did not make this request, ignore this email.",
  resetCta: "Choose a new password",
  resetExpire: "This link expires in 2 hours.",
  chatSubject: "New message about your stay",
  chatText: "You have received a new message in the balaruc.fr messaging.",
  expiredSubject: "Your booking request has expired",
  expiredText: "The owner did not reply within 24 hours. Your request has expired.",
  confirmedSubject: "Your booking is confirmed — create your account",
  confirmedText: (url) => `Your request is confirmed. To activate your client account, open this link: ${url}`,
  priceSubject: "Price proposal for your stay",
  priceText: (euros, message, url) =>
    `The owner proposes a price of €${euros}. ${message} You can accept or refuse this proposal${url ? ` by opening this link: ${url}` : " from your account"}.`,
  confirmed: "confirmed",
  cancelled: "cancelled",
  pending: "pending",
  periodSameYear: (from, to) => `from ${from} to ${to}`,
  periodCrossYear: (from, to) => `from ${from} to ${to}`
};

export function mailCopy(locale: UiLocale): Copy {
  const copy = locale === "en" ? en : fr;
  for (const [key, value] of Object.entries(copy)) {
    if (value == null || value === "") {
      throw new Error(`Missing mail translation: ${key} (${locale})`);
    }
  }
  return copy;
}

export function statusLabel(locale: UiLocale, status: string): string {
  const copy = mailCopy(locale);
  if (status === "CONFIRMED") return copy.confirmed;
  if (status === "CANCELLED") return copy.cancelled;
  return copy.pending;
}

export function formatStayPeriod(locale: UiLocale, start: Date, end: Date): string {
  const tag = locale === "en" ? "en-GB" : "fr-FR";
  const long = (d: Date, withYear: boolean) =>
    new Intl.DateTimeFormat(tag, {
      weekday: "long",
      day: "numeric",
      month: "long",
      ...(withYear ? { year: "numeric" } : {}),
      timeZone: "UTC"
    }).format(d);
  const copy = mailCopy(locale);
  if (start.getUTCFullYear() === end.getUTCFullYear()) {
    return copy.periodSameYear(long(start, false), long(end, true));
  }
  return copy.periodCrossYear(long(start, true), long(end, true));
}
