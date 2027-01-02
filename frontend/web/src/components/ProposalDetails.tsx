import type { DecisionDetails, ExpectedProposal } from "../lib/api";
import { useLocale } from "../lib/locale";
import { euros, stayDay } from "../lib/money";

export function expectedProposal(d: DecisionDetails, extension: boolean): ExpectedProposal {
  const terms = { depositCents: d.depositCents ?? null, ancillaryTotalCents: d.ancillaryTotalCents ?? 0 };
  return extension
    ? { ...terms, priceCents: d.extensionPriceCents ?? null, startDate: (d.extensionStartDate ?? d.startDate).slice(0, 10), endDate: (d.extensionEndDate ?? d.endDate).slice(0, 10) }
    : { ...terms, priceCents: d.proposedPriceCents ?? null, startDate: d.startDate.slice(0, 10), endDate: d.endDate.slice(0, 10) };
}

/** T5/R9 : récapitulatif de ce que le locataire accepte. */
export function ProposalDetails({ d, extension }: { d: DecisionDetails; extension: boolean }) {
  const { locale, t } = useLocale();
  const range = (a: string, b: string) => `${stayDay(a, locale)} → ${stayDay(b, locale)}`;
  const money = (c: number) => euros(c, locale);
  const fees = d.ancillaryTotalCents ?? 0;
  const rows: Array<[string, string]> = [];
  if (d.lodgingName) rows.push([t("decision.lodging"), d.lodgingName]);
  rows.push([t(extension ? "decision.currentStay" : "decision.stay"), range(d.startDate, d.endDate)]);
  const amount = (key: Parameters<typeof t>[0], c: number | null | undefined) => {
    if (c != null) rows.push([t(key), t("decision.amount", { euros: money(c) })]);
  };
  if (extension) {
    rows.push([t("decision.newStay"), range(d.extensionStartDate ?? d.startDate, d.extensionEndDate ?? d.endDate)]);
    amount("decision.agreed", d.agreedPriceCents);
    amount("decision.extensionPrice", d.extensionPriceCents);
    if (d.agreedPriceCents != null && d.extensionPriceCents != null) amount("decision.newTotal", d.agreedPriceCents + d.extensionPriceCents);
  } else {
    amount("decision.initial", d.initialPriceCents);
    amount("decision.proposed", d.proposedPriceCents);
    if (fees > 0) {
      amount("booking.fees", fees);
      if (d.proposedPriceCents != null) amount("booking.totalFees", d.proposedPriceCents + fees);
    }
    amount("decision.deposit", d.depositCents);
  }
  if (d.expiresAt) {
    rows.push([t("decision.deadline"), new Date(d.expiresAt).toLocaleString(locale === "en" ? "en-GB" : "fr-FR", { dateStyle: "short", timeStyle: "short" })]);
  }
  return (
    <div className="mt-3 rounded-2xl border border-slate-200 bg-white p-4 text-sm text-slate-800">
      <dl className="space-y-1">
        {rows.map(([k, v]) => (
          <div key={k} className="flex flex-wrap justify-between gap-x-4">
            <dt>{k}</dt>
            <dd className="font-semibold tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-2 text-xs text-slate-600">{t("decision.payDirect")}</p>
    </div>
  );
}
