import { bookingNightKeyUtc } from "../../shared/dates.js";
import { MAX_STAY_NIGHTS, assertStayRange, parseStayDate } from "../../shared/stayDates.js";
import { ancillarySnapshotFromFees, type AncillaryFeeService } from "../ancillaryFee/ancillaryFee.service.js";
import type { PricingPreviewBody, StayPricingSummary, StayPromoRulePricing } from "./pricing.dto.js";
import type { DayConfigPricingRow, PricingRepository } from "./pricing.repository.js";

/** Plafond de l’aperçu public : une année de nuits, y compris année bissextile. */
export const MAX_PREVIEW_NIGHTS = MAX_STAY_NIGHTS;

function pickStayPromoRule(nightKeys: string[], rules: StayPromoRulePricing[]): StayPromoRulePricing | null {
  let best: StayPromoRulePricing | null = null;
  for (const r of rules) {
    if (!r.active) continue;
    const from = bookingNightKeyUtc(r.validFrom);
    const to = bookingNightKeyUtc(r.validToInclusive);
    if (from > to) continue;
    if (nightKeys.length < r.minStayNights) continue;
    if (!nightKeys.every((d) => d >= from && d <= to)) continue;
    if (!best || r.promoPercent > best.promoPercent) best = r;
  }
  return best;
}

export function computeStayPricing(start: Date, end: Date, configs: DayConfigPricingRow[], stayPromoRules: StayPromoRulePricing[]): StayPricingSummary {
  const startKey = start.toISOString().slice(0, 10);
  const endLast = new Date(end);
  endLast.setUTCDate(endLast.getUTCDate() - 1);
  const endLastKey = endLast.toISOString().slice(0, 10);

  const fromDate = new Date(`${startKey}T00:00:00.000Z`);
  const toDate = new Date(`${endLastKey}T00:00:00.000Z`);

  const nights: StayPricingSummary["nights"] = [];

  if (toDate >= fromDate) {
    const dayConfigs = configs;
    const byDay = new Map(dayConfigs.map((d) => [d.date.toISOString().slice(0, 10), d]));

    for (let d = new Date(fromDate); d <= toDate; d.setUTCDate(d.getUTCDate() + 1)) {
      const day = d.toISOString().slice(0, 10);
      const cfg = byDay.get(day);
      const missingConfig = !cfg;
      const priceCents = cfg?.priceCents ?? 0;
      const promoPercent = cfg?.promoPercent ?? null;
      const promoLabel = cfg?.promoLabel ?? null;
      const promoCents = !missingConfig && promoPercent ? Math.round((priceCents * promoPercent) / 100) : 0;
      const finalCents = missingConfig ? 0 : Math.max(0, priceCents - promoCents);
      nights.push({ day, priceCents, promoPercent, promoLabel, promoCents, finalCents, missingConfig });
    }
  }

  const priceOnRequest = nights.some((n) => n.missingConfig);
  const pricedNights = nights.filter((n) => !n.missingConfig);
  const totalBeforePromoCents = priceOnRequest ? null : pricedNights.reduce((s, n) => s + n.priceCents, 0);
  const totalPromoCents = priceOnRequest ? null : pricedNights.reduce((s, n) => s + n.promoCents, 0);
  const totalAfterDayPromosCents = priceOnRequest ? null : pricedNights.reduce((s, n) => s + n.finalCents, 0);

  const nightKeys = nights.map((n) => n.day);
  const matchedRule = priceOnRequest ? null : pickStayPromoRule(nightKeys, stayPromoRules);
  const totalStayPromoCents =
    priceOnRequest || totalAfterDayPromosCents == null
      ? null
      : matchedRule
        ? Math.round((totalAfterDayPromosCents * matchedRule.promoPercent) / 100)
        : 0;
  const totalCents =
    priceOnRequest || totalAfterDayPromosCents == null || totalStayPromoCents == null
      ? null
      : Math.max(0, totalAfterDayPromosCents - totalStayPromoCents);

  return {
    nightsCount: nights.length,
    startKey,
    endKey: end.toISOString().slice(0, 10),
    nights,
    priceOnRequest,
    totalBeforePromoCents,
    totalPromoCents,
    totalAfterDayPromosCents,
    stayPromo: matchedRule
      ? {
          ruleId: matchedRule.id,
          label: matchedRule.label,
          promoPercent: matchedRule.promoPercent,
          promoCents: totalStayPromoCents ?? 0,
          minStayNights: matchedRule.minStayNights,
          validFrom: bookingNightKeyUtc(matchedRule.validFrom),
          validToInclusive: bookingNightKeyUtc(matchedRule.validToInclusive)
        }
      : null,
    totalStayPromoCents,
    totalCents
  };
}

export class PricingService {
  constructor(
    private readonly pricing: PricingRepository,
    private readonly ancillaryFees: AncillaryFeeService
  ) {}

  async computeStayPricingSummary(start: Date, end: Date): Promise<StayPricingSummary> {
    const fromDate = new Date(`${start.toISOString().slice(0, 10)}T00:00:00.000Z`);
    const toDate = new Date(Date.parse(`${end.toISOString().slice(0, 10)}T00:00:00.000Z`) - 86_400_000);
    const [configs, rules] = await Promise.all([
      toDate >= fromDate ? this.pricing.findDayConfigsInRange(fromDate, toDate) : [],
      this.pricing.findAllStayPromoRules()
    ]);
    return computeStayPricing(start, end, configs, rules);
  }

  async preview(body: PricingPreviewBody) {
    const start = parseStayDate(body.startDate, "INVALID_START");
    const end = parseStayDate(body.endDate, "INVALID_END");
    assertStayRange(start, end);
    const pricing = await this.computeStayPricingSummary(start, end);
    const feeRows = await this.ancillaryFees.loadActiveOrdered();
    const { ancillaryTotalCents } = ancillarySnapshotFromFees(feeRows);
    const deposit = await this.pricing.findDeposit();
    return {
      ...pricing,
      // T2 : caution détaillée à la demande, hors total du séjour.
      depositCents: deposit?.depositCents ?? null,
      depositReturnDays: deposit?.depositReturnDays ?? null,
      ancillaryFees: feeRows,
      ancillaryTotalCents,
      grandTotalCents: pricing.totalCents == null ? null : pricing.totalCents + ancillaryTotalCents
    };
  }
}
