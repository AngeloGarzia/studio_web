import { Router } from "express";
import { rateLimit } from "../../middleware/rateLimit.js";
import type { PricingController } from "./pricing.controller.js";

const publicPricingPreviewLimit = rateLimit({
  windowMs: 15 * 60_000,
  max: 60,
  prefix: "public-pricing-preview",
  message: "RATE_LIMITED"
});

export function createPricingRouter(controller: PricingController): Router {
  const r = Router();
  r.post("/public/booking-pricing-preview", publicPricingPreviewLimit, controller.preview);
  return r;
}
