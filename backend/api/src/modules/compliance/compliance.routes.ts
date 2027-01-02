import { Router } from "express";
import { subscriptionTerms } from "../../shared/subscription.js";
import { listMailFailures } from "../mail/mailOutbox.js";
import { listStorageFailures } from "../../shared/storageCleanup.js";
import { z } from "zod";
import { requireAdmin, requireAuth, requireSuperAdmin } from "../../middleware/auth.js";
import { parsePage } from "../../shared/pagination.js";
import { asyncHandler, routeParam } from "../../shared/http.js";
import type { AuthedRequest } from "../../middleware/auth.js";
import type { ComplianceService } from "./compliance.service.js";

const ReviewBody = z.object({
  bookingId: z.string().trim().min(1),
  rating: z.number().int().min(1).max(5),
  body: z.string().trim().min(1).max(2000)
});
const ReasonBody = z.object({ reason: z.string().trim().min(1).max(2000) });
const ReplyBody = z.object({ reply: z.string().trim().min(1).max(2000) });
const ModerateBody = z.object({ status: z.enum(["PUBLISHED", "REJECTED"]) });
const ChargeBody = z.object({
  year: z.number().int().min(2020).max(2100),
  chargesDueCents: z.number().int().nonnegative(),
  chargesPaidCents: z.number().int().nonnegative(),
  notes: z.string().max(2000).optional()
});

export function createComplianceRouter(service: ComplianceService): Router {
  const r = Router();
  r.get(
    "/admin/mail-failures",
    requireSuperAdmin,
    asyncHandler(async (req, res) => res.json(await listMailFailures(parsePage(req.query))))
  );
  r.get("/admin/storage-failures", requireSuperAdmin, asyncHandler(async (_req, res) => res.json(await listStorageFailures())));
  r.get("/admin/unverified-listings", requireSuperAdmin, asyncHandler(async (req, res) => res.json(await service.listUnverifiedListings(parsePage(req.query)))));
  r.get("/admin/subscription-reminders", requireSuperAdmin, (_req, res) => {
    const terms = subscriptionTerms();
    res.json(terms ? { active: true, ...terms } : { active: false });
  });
  r.post(
    "/reviews",
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res) => {
      const body = ReviewBody.parse(req.body);
      return res.status(201).json(await service.createReview(req.auth!.sub, body.bookingId, body.rating, body.body));
    })
  );
  r.get(
    "/admin/reviews",
    requireSuperAdmin,
    asyncHandler(async (req: AuthedRequest, res) => res.json(await service.listPendingReviews(req.auth!.role, parsePage(req.query))))
  );
  r.get(
    "/admin/reviews/published",
    requireAdmin,
    asyncHandler(async (req: AuthedRequest, res) =>
      res.json(await service.listPublishedReviews(req.auth!.sub, req.auth!.role, parsePage(req.query)))
    )
  );
  r.post(
    "/admin/reviews/:id/moderate",
    requireSuperAdmin,
    asyncHandler(async (req: AuthedRequest, res) => {
      const body = ModerateBody.parse(req.body);
      return res.json(await service.moderateReview(req.auth!.role, routeParam(req, "id"), body.status));
    })
  );
  r.post(
    "/admin/reviews/:id/reply",
    requireAdmin,
    asyncHandler(async (req: AuthedRequest, res) => {
      const body = ReplyBody.parse(req.body);
      return res.json(await service.replyReview(req.auth!.sub, req.auth!.role, routeParam(req, "id"), body.reply));
    })
  );
  r.post(
    "/reports/users/:id",
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res) => {
      const body = ReasonBody.parse(req.body);
      return res.status(201).json(await service.reportUser(req.auth!.sub, routeParam(req, "id"), body.reason));
    })
  );
  r.get(
    "/admin/user-reports",
    requireSuperAdmin,
    asyncHandler(async (req: AuthedRequest, res) => res.json(await service.listUserReports(req.auth!.role)))
  );
  r.post(
    "/admin/users/:id/block",
    requireSuperAdmin,
    asyncHandler(async (req: AuthedRequest, res) => res.json(await service.blockUser(req.auth!.role, routeParam(req, "id"))))
  );
  r.post(
    "/me/deletion-request",
    requireAuth,
    asyncHandler(async (req: AuthedRequest, res) => res.json(await service.requestDeletion(req.auth!.sub)))
  );
  r.get(
    "/admin/deletion-requests",
    requireSuperAdmin,
    asyncHandler(async (req: AuthedRequest, res) => res.json(await service.listDeletionRequests(req.auth!.role)))
  );
  r.post(
    "/admin/users/:id/delete-data",
    requireSuperAdmin,
    asyncHandler(async (req: AuthedRequest, res) => res.json(await service.completeDeletion(req.auth!.role, routeParam(req, "id"))))
  );
  r.post(
    "/admin/compliance/purge-orphans",
    requireSuperAdmin,
    asyncHandler(async (req: AuthedRequest, res) => res.json(await service.purgeOrphanPersonalData(req.auth!.role)))
  );
  r.post(
    "/public/establishments/:id/report",
    asyncHandler(async (req, res) => {
      const body = ReasonBody.parse(req.body);
      return res.status(201).json(await service.reportListing(routeParam(req, "id"), body.reason));
    })
  );
  r.get(
    "/admin/listing-reports",
    requireSuperAdmin,
    asyncHandler(async (req: AuthedRequest, res) => res.json(await service.listListingReports(req.auth!.role)))
  );
  r.post(
    "/admin/listing-reports/:id/contacted",
    requireSuperAdmin,
    asyncHandler(async (req: AuthedRequest, res) =>
      res.json(await service.markListingOwnerContacted(req.auth!.role, routeParam(req, "id")))
    )
  );
  r.post(
    "/admin/listing-reports/:id/hide",
    requireSuperAdmin,
    asyncHandler(async (req: AuthedRequest, res) =>
      res.json(await service.hideListingAfterContact(req.auth!.role, routeParam(req, "id")))
    )
  );
  r.put(
    "/admin/establishments/:id/tenants/:tenantId/charges",
    requireAdmin,
    asyncHandler(async (req: AuthedRequest, res) => {
      const body = ChargeBody.parse(req.body);
      return res.json(
        await service.upsertChargeRegularization(
          req.auth!.sub,
          req.auth!.role,
          routeParam(req, "id"),
          routeParam(req, "tenantId"),
          body
        )
      );
    })
  );
  r.get(
    "/admin/subscription",
    requireAdmin,
    asyncHandler(async (req: AuthedRequest, res) => res.json(await service.ownerSubscription(req.auth!.sub, req.auth!.role)))
  );
  r.post(
    "/admin/owners/:id/subscription/paid",
    requireSuperAdmin,
    asyncHandler(async (req: AuthedRequest, res) => {
      const year = typeof req.body?.year === "number" ? req.body.year : undefined;
      return res.json(await service.markSubscriptionPaid(req.auth!.role, routeParam(req, "id"), year));
    })
  );
  return r;
}
