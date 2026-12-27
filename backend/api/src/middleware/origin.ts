import type { NextFunction, Request, Response } from "express";
import { getAppOrigins } from "../config/appOrigin.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function normalizeOrigin(raw: string): string {
  return raw.trim().replace(/\/$/, "");
}

/** Toute écriture doit venir d’une origine listée dans APP_ORIGIN. */
export function requireTrustedOrigin(req: Request, res: Response, next: NextFunction) {
  if (SAFE_METHODS.has(req.method.toUpperCase())) return next();
  const header = req.headers.origin;
  const origin = typeof header === "string" ? normalizeOrigin(header) : "";
  if (!origin || !getAppOrigins().includes(origin)) {
    return res.status(403).json({ error: "ORIGIN_FORBIDDEN" });
  }
  return next();
}
