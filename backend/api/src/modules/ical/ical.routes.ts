import { Router, type NextFunction, type Response } from "express";
import { z } from "zod";
import { requireAdmin, requireSuperAdmin, type AuthedRequest } from "../../middleware/auth.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { currentEstablishmentId } from "../../shared/establishmentContext.js";
import { asyncHandler, routeParam } from "../../shared/http.js";
import { getEnv } from "../../config/env.js";
import type { IcalService } from "./ical.service.js";

const SyncBody = z.object({ acceptRelease: z.union([z.string().min(1).max(100), z.boolean()]).optional() });
const FeedBody = z.object({ url: z.string().trim().min(1).max(2000) });

function ownerOnly(req: AuthedRequest, res: Response, next: NextFunction) {
  if (req.auth?.role !== "OWNER" && req.auth?.role !== "ADMIN") return res.status(403).json({ error: "FORBIDDEN" });
  next();
}

/** Fermé : seul l’admin accède, pour l’essai réel. */
const allowed = (req: AuthedRequest) => getEnv().ICAL_ENABLED || req.auth?.role === "ADMIN";
function switchedOn(req: AuthedRequest, res: Response, next: NextFunction) {
  if (!allowed(req)) return res.status(403).json({ error: "ICAL_DISABLED" });
  next();
}

export function createIcalRouter(service: IcalService): Router {
  const r = Router();
  const guard = [requireAdmin, ownerOnly, switchedOn];
  const write = rateLimit({ windowMs: 15 * 60_000, max: 60, prefix: "ical-write" });
  r.get("/admin/ical", requireAdmin, ownerOnly, asyncHandler(async (req, res) =>
    res.json(allowed(req)
      ? { enabled: true, trial: !getEnv().ICAL_ENABLED, ...(await service.overview(currentEstablishmentId())) }
      : { enabled: false, trial: false, feeds: [], exportCreatedAt: null, conflicts: [] })));
  r.post("/admin/ical/feeds", ...guard, write, asyncHandler(async (req, res) =>
    res.status(201).json(await service.addFeed(currentEstablishmentId(), FeedBody.parse(req.body).url))));
  r.post("/admin/ical/feeds/:id/sync", ...guard, write, asyncHandler(async (req, res) =>
    res.json(await service.sync(currentEstablishmentId(), routeParam(req, "id"), SyncBody.parse(req.body ?? {}).acceptRelease))));
  r.delete("/admin/ical/feeds/:id", ...guard, asyncHandler(async (req, res) =>
    res.json(await service.removeFeed(currentEstablishmentId(), routeParam(req, "id")))));
  r.post("/admin/ical/export", ...guard, write, asyncHandler(async (_req, res) => res.json(await service.createExport(currentEstablishmentId()))));
  r.delete("/admin/ical/export", ...guard, asyncHandler(async (_req, res) => res.json(await service.revokeExport(currentEstablishmentId()))));
  r.get("/admin/ical-conflicts", requireSuperAdmin, asyncHandler(async (_req, res) => res.json(await service.allConflicts())));
  r.get("/public/ical/:file", rateLimit({ windowMs: 15 * 60_000, max: 600, prefix: "ical-export" }), asyncHandler(async (req, res) => {
    const body = await service.exportFeed(routeParam(req, "file"));
    res.setHeader("Content-Type", "text/calendar; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    return res.send(body);
  }));
  return r;
}
