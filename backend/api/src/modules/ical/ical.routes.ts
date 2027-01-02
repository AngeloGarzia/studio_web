import { Router, type NextFunction, type Response } from "express";
import { z } from "zod";
import { requireAdmin, requireSuperAdmin, type AuthedRequest } from "../../middleware/auth.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { currentEstablishmentId } from "../../shared/establishmentContext.js";
import { asyncHandler, routeParam } from "../../shared/http.js";
import { getEnv } from "../../config/env.js";
import type { IcalService } from "./ical.service.js";

const SyncBody = z.object({ acceptRelease: z.union([z.string().min(1).max(100), z.boolean()]).optional() });
const ResolveBody = z.object({ acceptRelease: z.string().min(1).max(100) });
const FeedBody = z.object({ url: z.string().trim().min(1).max(2000) });

function ownerOnly(req: AuthedRequest, res: Response, next: NextFunction) {
  if (req.auth?.role !== "OWNER" && req.auth?.role !== "ADMIN") return res.status(403).json({ error: "FORBIDDEN" });
  next();
}

/**
 * Fermé : seul l’admin crée, pour l’essai réel. La gestion de l’existant
 * (voir, confirmer une libération, supprimer, révoquer) reste ouverte aux
 * propriétaires : une suspension ne doit jamais devenir irrésoluble.
 */
const allowed = (req: AuthedRequest) => getEnv().ICAL_ENABLED || req.auth?.role === "ADMIN";
function switchedOn(req: AuthedRequest, res: Response, next: NextFunction) {
  if (!allowed(req)) return res.status(403).json({ error: "ICAL_DISABLED" });
  next();
}

export function createIcalRouter(service: IcalService): Router {
  const r = Router();
  const guard = [requireAdmin, ownerOnly];
  const write = rateLimit({ windowMs: 15 * 60_000, max: 60, prefix: "ical-write" });
  r.get("/admin/ical", ...guard, asyncHandler(async (req, res) =>
    res.json({ enabled: allowed(req as AuthedRequest), trial: !getEnv().ICAL_ENABLED && (req as AuthedRequest).auth?.role === "ADMIN", ...(await service.overview(currentEstablishmentId())) })));
  r.post("/admin/ical/feeds", ...guard, switchedOn, write, asyncHandler(async (req, res) =>
    res.status(201).json(await service.addFeed(currentEstablishmentId(), FeedBody.parse(req.body).url))));
  r.post("/admin/ical/feeds/:id/sync", ...guard, write, asyncHandler(async (req, res) => {
    const { acceptRelease } = SyncBody.parse(req.body ?? {});
    // Fermé : seule la confirmation d’une libération (chaîne) passe, pas la synchro manuelle.
    if (!allowed(req as AuthedRequest) && typeof acceptRelease !== "string") return res.status(403).json({ error: "ICAL_DISABLED" });
    return res.json(await service.sync(currentEstablishmentId(), routeParam(req, "id"), acceptRelease));
  }));
  r.delete("/admin/ical/feeds/:id", ...guard, asyncHandler(async (req, res) =>
    res.json(await service.removeFeed(currentEstablishmentId(), routeParam(req, "id")))));
  r.post("/admin/ical/export", ...guard, switchedOn, write, asyncHandler(async (_req, res) => res.json(await service.createExport(currentEstablishmentId()))));
  r.delete("/admin/ical/export", ...guard, asyncHandler(async (_req, res) => res.json(await service.revokeExport(currentEstablishmentId()))));
  r.get("/admin/ical-conflicts", requireSuperAdmin, asyncHandler(async (_req, res) => res.json(await service.allConflicts())));
  r.get("/admin/ical-held", requireSuperAdmin, asyncHandler(async (_req, res) => res.json(await service.heldFeeds())));
  r.post("/admin/ical-held/:id/resolve", requireSuperAdmin, write, asyncHandler(async (req, res) =>
    res.json(await service.resolveHeld(routeParam(req, "id"), ResolveBody.parse(req.body ?? {}).acceptRelease))));
  r.get("/public/ical/:file", rateLimit({ windowMs: 15 * 60_000, max: 600, prefix: "ical-export" }), asyncHandler(async (req, res) => {
    const body = await service.exportFeed(routeParam(req, "file"));
    res.setHeader("Content-Type", "text/calendar; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    return res.send(body);
  }));
  return r;
}
