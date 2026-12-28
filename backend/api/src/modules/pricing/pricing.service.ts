import { bookingNightKeyUtc } from "../../shared/dates.js";
import { AppError } from "../../shared/http.js";
import { ancillarySnapshotFromFees, type AncillaryFeeService } from "../ancillaryFee/ancillaryFee.service.js";
import type { PricingPreviewBody, StayPricingSummary, StayPromoRulePricing } from "./pricing.dto.js";
import type { PricingRepository } from "./pricing.repository.js";

/** Plafond de l’aperçu public : une année de nuits, y compris année bissextile. */
export const MAX_PREVIEW_NIGHTS = 366;

function parseStayDate(value: string, invalidCode: "INVALID_START" | "INVALID_END"): Date {
  const ymd = value.slice(0, 10);
  const date = new Date(`${ymd}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== ymd) {
    throw new AppError(invalidCode, 400);
  }
  return date;
}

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

export class PricingService {
  constructor(
    private readonly pricing: PricingRepository,
    private readonly ancillaryFees: AncillaryFeeService
  ) {}

  async computeStayPricingSummary(start: Date, end: Date): Promise<StayPricingSummary> {
    const startKey = start.toISOString().slice(0, 10);
    const endLast = new Date(end);
    endLast.setUTCDate(endLast.getUTCDate() - 1);
    const endLastKey = endLast.toISOString().slice(0, 10);

    const fromDate = new Date(`${startKey}T00:00:00.000Z`);
    const toDate = new Date(`${endLastKey}T00:00:00.000Z`);

    const nights: StayPricingSummary["nights"] = [];

    if (toDate >= fromDate) {
      const dayConfigs = await this.pricing.findDayConfigsInRange(fromDate, toDate);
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

    const stayPromoRules = await this.pricing.findAllStayPromoRules();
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

  async preview(body: PricingPreviewBody) {
    const start = parseStayDate(body.startDate, "INVALID_START");
    const end = parseStayDate(body.endDate, "INVALID_END");
    if (end <= start) throw new AppError("INVALID_RANGE", 400);
    const nights = Math.round((end.getTime() - start.getTime()) / 86_400_000);
    if (nights > MAX_PREVIEW_NIGHTS) throw new AppError("INVALID_RANGE", 400);
    const pricing = await this.computeStayPricingSummary(start, end);
    const feeRows = await this.ancillaryFees.loadActiveOrdered();
    const { ancillaryTotalCents } = ancillarySnapshotFromFees(feeRows);
    return {
      ...pricing,
      ancillaryFees: feeRows,
      ancillaryTotalCents,
      grandTotalCents: pricing.totalCents == null ? null : pricing.totalCents + ancillaryTotalCents
    };
  }
}
