import type { NextFunction, Response } from "express";
import { prisma } from "../infra/db.js";
import { AppError } from "../shared/http.js";
import { readPublicEstablishmentId } from "../shared/publicEstablishmentCookie.js";
import { runWithEstablishment } from "../shared/establishmentContext.js";
import type { AuthedRequest } from "./auth.js";
import { isManagerRole } from "../shared/roles.js";
import { PUBLIC_PUBLISHED_WHERE } from "../shared/publicCatalog.js";

async function resolveEstablishmentId(req: AuthedRequest): Promise<string> {
  const path = req.path || "";
  const publicVisit = path === "/public" || path.startsWith("/public/");
  const usesPublicChoice = !req.auth || req.auth.role === "CLIENT" || publicVisit;
  if (usesPublicChoice) {
    const picked = readPublicEstablishmentId(req);
    if (picked) {
      const chosen = await prisma.establishment.findFirst({
        where: { id: picked, ...PUBLIC_PUBLISHED_WHERE },
        select: { id: true }
      });
      if (chosen) return chosen.id;
    }
  }

  if (req.auth && isManagerRole(req.auth.role)) {
    const isAdmin = req.auth.role === "ADMIN";
    const scope = isAdmin
      ? {}
      : req.auth.role === "MANAGER"
        ? { members: { some: { userId: req.auth.sub } } }
        : {
            OR: [
              { members: { some: { userId: req.auth.sub } } },
              { owners: { some: { owner: { userId: req.auth.sub } } } }
            ]
          };
    const user = await prisma.user.findUnique({
      where: { id: req.auth.sub },
      select: { activeEstablishmentId: true }
    });
    if (user?.activeEstablishmentId) {
      const active = await prisma.establishment.findFirst({
        where: { id: user.activeEstablishmentId, ...scope },
        select: { id: true }
      });
      if (active) return active.id;
    }
    const firstLinked = await prisma.establishment.findFirst({
      where: scope,
      orderBy: { createdAt: "asc" },
      select: { id: true }
    });
    if (firstLinked) return firstLinked.id;
    throw new AppError("NO_ESTABLISHMENT", 503);
  }

  const fallback =
    (await prisma.establishment.findFirst({
      where: { isDefault: true, ...PUBLIC_PUBLISHED_WHERE },
      orderBy: { createdAt: "asc" }
    })) ??
    (await prisma.establishment.findFirst({ where: PUBLIC_PUBLISHED_WHERE, orderBy: { createdAt: "asc" } }));
  if (!fallback) throw new AppError("NO_ESTABLISHMENT", 503);
  return fallback.id;
}

export function establishmentContext(req: AuthedRequest, _res: Response, next: NextFunction) {
  const path = req.path || "";
  if (path === "/health" || path.endsWith("/health")) return next();
  // Catalogue, fiche par slug, fichiers SEO, auth et comptes n’ont pas besoin d’un logement courant.
  if (
    path.startsWith("/auth/") ||
    path === "/public/establishments" ||
    path === "/public/monthly-establishments" ||
    path.startsWith("/public/establishments/by-slug/") ||
    path.startsWith("/public/bookings/") ||
    /^\/public\/establishments\/[^/]+\/report$/.test(path) ||
    path === "/public/sitemap.xml" ||
    path === "/public/robots.txt" ||
    path === "/reviews" ||
    path === "/me/deletion-request" ||
    path === "/me/locale" ||
    path.startsWith("/reports/") ||
    path.startsWith("/admin/reviews") ||
    path.startsWith("/admin/user-reports") ||
    path.startsWith("/admin/listing-reports") ||
    path.startsWith("/admin/deletion-requests") ||
    path.startsWith("/admin/users/") ||
    path === "/admin/subscription"
  ) {
    return next();
  }
  void resolveEstablishmentId(req)
    .then((id) => {
      runWithEstablishment(id, () => next());
    })
    .catch(next);
}
