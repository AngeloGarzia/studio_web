import { z } from "zod";

const StayDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}(?:T00:00:00(?:\.\d{1,3})?Z)?$/, "INVALID_DATE");

export const PricingPreviewBodySchema = z.object({
  startDate: StayDateSchema,
  endDate: StayDateSchema
});
export type PricingPreviewBody = z.infer<typeof PricingPreviewBodySchema>;

export type StayPromoRulePricing = {
  id: string;
  active: boolean;
  validFrom: Date;
  validToInclusive: Date;
  minStayNights: number;
  promoPercent: number;
  label: string | null;
};

export type StayPricingSummary = {
  nightsCount: number;
  startKey: string;
  endKey: string;
  nights: Array<{
    day: string;
    priceCents: number;
    promoPercent: number | null;
    promoLabel: string | null;
    promoCents: number;
    finalCents: number;
    missingConfig: boolean;
  }>;
  priceOnRequest: boolean;
  totalBeforePromoCents: number | null;
  totalPromoCents: number | null;
  totalAfterDayPromosCents: number | null;
  stayPromo: {
    ruleId: string;
    label: string | null;
    promoPercent: number;
    promoCents: number;
    minStayNights: number;
    validFrom: string;
    validToInclusive: string;
  } | null;
  totalStayPromoCents: number | null;
  totalCents: number | null;
};
