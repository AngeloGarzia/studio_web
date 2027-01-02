import { Router } from "express";
import { requireAdmin, requireSuperAdmin } from "../../middleware/auth.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { quittanceUpload } from "../../shared/mailAttachments.js";
import type { EstablishmentController } from "./establishment.controller.js";

const publicDatedSearchLimit = rateLimit({
  windowMs: 15 * 60_000,
  max: 60,
  prefix: "public-establishment-search",
  message: "RATE_LIMITED"
});

export function createEstablishmentRouter(controller: EstablishmentController): Router {
  const r = Router();
  r.get("/public/monthly-establishments", controller.publicMonthlyList);
  r.get("/public/establishments", (req, res, next) => {
    if (req.query.arrival || req.query.departure) {
      publicDatedSearchLimit(req, res, next);
      return;
    }
    next();
  }, controller.publicList);
  r.get("/public/establishments/by-slug/:slug", controller.publicBySlug);
  r.get("/public/establishments/by-slug/:slug/reviews", controller.publicReviews);
  r.get("/public/sitemap.xml", controller.publicSitemap);
  r.get("/public/robots.txt", controller.publicRobots);
  r.get("/public/visit", controller.publicVisit);
  r.post("/public/establishments/:id/choose", controller.choosePublic);
  r.delete("/public/establishments/choice", controller.clearPublic);
  r.get("/admin/directory", requireAdmin, controller.directory);
  r.post("/admin/managers", requireSuperAdmin, controller.createManager);
  r.put("/admin/managers/:managerId/establishments", requireSuperAdmin, controller.assignManager);
  r.post("/admin/directory/owners", requireAdmin, controller.createDirectoryOwner);
  r.post("/admin/directory/tenants", requireAdmin, controller.createDirectoryTenant);
  r.post("/admin/directory/owners/:ownerId/account", requireSuperAdmin, controller.createOwnerAccount);
  r.post("/admin/directory/tenants/:tenantId/account", requireSuperAdmin, controller.createTenantAccount);
  r.post("/admin/directory/owners/:ownerId/confirmation", requireSuperAdmin, controller.sendOwnerConfirmation);
  r.post("/admin/directory/tenants/:tenantId/confirmation", requireSuperAdmin, controller.sendTenantConfirmation);
  r.get("/admin/directory/owners/:ownerId/signature", requireAdmin, controller.ownerSignature);
  r.put("/admin/directory/owners/:ownerId/signature", requireAdmin, controller.saveOwnerSignature);
  r.delete("/admin/directory/owners/:ownerId/signature", requireAdmin, controller.clearOwnerSignature);
  r.patch("/admin/directory/owners/:ownerId", requireAdmin, controller.updateDirectoryOwner);
  r.patch("/admin/directory/tenants/:tenantId", requireAdmin, controller.updateDirectoryTenant);
  r.get("/admin/owners", requireAdmin, controller.listOwners);
  r.post("/admin/owners", requireAdmin, controller.createOwner);
  r.patch("/admin/owners/:ownerId", requireAdmin, controller.updateOwner);
  r.delete("/admin/owners/:ownerId", requireAdmin, controller.deleteOwner);
  r.get("/admin/establishments", requireAdmin, controller.list);
  r.get("/admin/establishments/:id/images", requireAdmin, controller.images);
  r.post("/admin/establishments/:id/owners", requireAdmin, controller.attachOwner);
  r.delete("/admin/establishments/:id/owners/:ownerId", requireAdmin, controller.detachOwner);
  r.post("/admin/establishments", requireAdmin, controller.create);
  r.post("/admin/establishments/monthly-quittance", requireAdmin, quittanceUpload, controller.sendMonthlyQuittance);
  r.post("/admin/establishments/monthly-quittance/preview", requireAdmin, controller.previewMonthlyQuittance);
  r.post("/admin/establishments/:id/activate", requireAdmin, controller.activate);
  r.post("/admin/establishments/:id/tenants", requireAdmin, controller.createTenant);
  r.get("/admin/establishments/:id/tenants/:tenantId", requireAdmin, controller.tenantFile);
  r.patch("/admin/establishments/:id/tenants/:tenantId", requireAdmin, controller.updateTenant);
  r.post("/admin/establishments/:id/tenants/:tenantId/receipts/:receiptId/send", requireAdmin, controller.resendReceipt);
  r.delete("/admin/establishments/:id/tenants/:tenantId", requireAdmin, controller.deleteTenant);
  r.post("/admin/establishments/:id/publication-request", requireAdmin, controller.requestPublication);
  r.post("/admin/establishments/:id/archive", requireSuperAdmin, controller.archive);
  r.post("/admin/establishments/:id/unarchive", requireSuperAdmin, controller.unarchive);
  r.post("/admin/establishments/:id/publish", requireSuperAdmin, controller.publish);
  r.post("/admin/establishments/:id/withdraw-request", requireAdmin, controller.requestWithdrawal);
  r.post("/admin/establishments/:id/withdraw", requireSuperAdmin, controller.approveWithdrawal);
  r.post("/admin/directory/owners/:ownerId/verify-identity", requireSuperAdmin, controller.verifyOwnerIdentity);
  r.patch("/admin/establishments/:id", requireAdmin, controller.update);
  r.delete("/admin/establishments/:id", requireAdmin, controller.remove);
  return r;
}
