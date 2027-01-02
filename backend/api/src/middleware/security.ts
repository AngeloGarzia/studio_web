import type { NextFunction, Request, Response } from "express";
import { getEnv } from "../config/env.js";
import { rateLimit } from "./rateLimit.js";

const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'";

export function securityHeaders(_req: Request, res: Response, next: NextFunction) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.setHeader("Content-Security-Policy", API_CSP);
  if (getEnv().NODE_ENV === "production") res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  // Le lecteur PDF intégré des navigateurs refuse une CSP fermée.
  const writeHead = res.writeHead.bind(res) as (...args: unknown[]) => Response;
  res.writeHead = ((...args: unknown[]) => {
    if (String(res.getHeader("Content-Type") ?? "").startsWith("application/pdf")) res.removeHeader("Content-Security-Policy");
    // Express réécrit cet en-tête sur ses 404 par défaut.
    else if (res.getHeader("Content-Security-Policy") === "default-src 'none'") res.setHeader("Content-Security-Policy", API_CSP);
    return writeHead(...args);
  }) as Response["writeHead"];
  next();
}

export function mediaHeaders(res: Response, contentType: string | undefined, allowed: ReadonlySet<string>) {
  const type = (contentType ?? "").split(";")[0]!.trim().toLowerCase();
  const safe = allowed.has(type);
  res.setHeader("Content-Type", safe ? type : "application/octet-stream");
  res.setHeader("Content-Disposition", safe ? "inline" : "attachment");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox; frame-ancestors 'none'");
}

const limit = (prefix: string, max: number) => rateLimit({ windowMs: 15 * 60_000, max, prefix });

const RULES: Array<[RegExp, ReturnType<typeof rateLimit>]> = [
  [/^\/public\/establishments\/[^/]+\/report$/, limit("listing-report", 10)],
  [/^\/(reviews|reports\/users\/[^/]+|me\/deletion-request)$/, limit("client-report", 20)],
  [/^\/bookings(\/[^/]+\/(price|extension)-decision)?$/, limit("client-booking", 30)],
  [/^\/chat\/messages\/[^/]+$/, limit("chat", 120)],
  [/^\/public\/ping$/, limit("ping", 60)],
  [/^\/(admin\/)?bookings\/[^/]+\/contract$/, limit("contract", 60)],
  [
    /^\/admin\/(bookings\/[^/]+\/(send-email|proposal|price-proposal|quittance)|establishments\/monthly-quittance|establishments\/[^/]+\/tenants\/[^/]+\/receipts\/[^/]+\/send|directory\/(owners|tenants)\/[^/]+\/confirmation)$/,
    limit("admin-mail", 60)
  ],
  [/^\/admin\/(bookings|establishments|establishments\/[^/]+\/publication-request)$/, limit("admin-create", 60)],
  [/^\/admin\/(portfolio\/(upload|thumbnails\/backfill|[^/]+\/(confirm|thumbnail))|bookings\/[^/]+\/platform-image)$/, limit("upload", 120)]
];

/** Limites centralisées ; le chemin est normalisé comme le routage Express (casse, barre finale). */
export function sensitiveRateLimits(req: Request, res: Response, next: NextFunction) {
  const path = req.path.toLowerCase().replace(/\/+$/, "");
  const isContract = path.endsWith("/contract");
  if (req.method !== "POST" && req.method !== "PUT" && !isContract) return next();
  const rule = RULES.find(([re]) => re.test(path));
  return rule ? rule[1](req, res, next) : next();
}
