import type { Request, Response, NextFunction } from "express";
import { prisma } from "../infra/db.js";
import type { AuthedRequest } from "./auth.js";

function getForwardedFor(req: Request): string | undefined {
  const xff = req.headers["x-forwarded-for"];
  if (typeof xff === "string") return xff;
  if (Array.isArray(xff)) return xff.join(", ");
  return undefined;
}

export async function logAccess(req: AuthedRequest, _res: Response, next: NextFunction) {
  // Images et sondes de santé : volume élevé sans intérêt d’audit.
  if (req.method === "GET" && (req.path.startsWith("/public/media/") || req.path === "/health")) return next();
  void prisma.accessLog
    .create({
      data: {
        ip: req.ip,
        forwardedFor: getForwardedFor(req)?.slice(0, 200),
        method: req.method,
        path: req.originalUrl.replace(/(\/ical\/)[^/?#]+/i, (all, pre) => (/\/public\/ical\//i.test(req.originalUrl) ? `${pre}[masqué]` : all)).slice(0, 500),
        userAgent: req.headers["user-agent"]?.slice(0, 300) ?? null,
        referer: req.headers.referer?.split("?")[0]!.slice(0, 300) ?? null,
        userId: req.auth?.sub ?? null,
        userRole: req.auth?.role ?? null
      }
    })
    .catch(() => {});

  next();
}
