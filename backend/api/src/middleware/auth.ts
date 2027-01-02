import type { Request, Response, NextFunction } from "express";
import { createHash, randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import { getEnv } from "../config/env.js";
import { prisma } from "../infra/db.js";
import { isManagerRole, type AppRole } from "../shared/roles.js";

const TOKEN_NAME = "sdg_token";
/** Aligné sur JWT expiresIn. */
export const AUTH_COOKIE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export type AuthTokenPayload = {
  sub: string;
  role: AppRole;
  email: string;
  sessionVersion: number;
};

function cookieOptions() {
  const isProd = getEnv().NODE_ENV === "production";
  return {
    httpOnly: true as const,
    sameSite: (isProd ? "none" : "lax") as "none" | "lax",
    secure: isProd,
    path: "/",
    maxAge: AUTH_COOKIE_MAX_AGE_MS
  };
}

export function signAuthToken(payload: AuthTokenPayload): string {
  const env = getEnv();
  return jwt.sign(payload, env.JWT_SECRET, { expiresIn: "7d", jwtid: randomUUID() });
}

export function setAuthCookie(res: Response, token: string) {
  res.cookie(TOKEN_NAME, token, cookieOptions());
}

export function clearAuthCookie(res: Response) {
  const opts = cookieOptions();
  res.clearCookie(TOKEN_NAME, {
    path: opts.path,
    sameSite: opts.sameSite,
    secure: opts.secure,
    httpOnly: opts.httpOnly
  });
}

export function getTokenFromReq(req: Request): string | undefined {
  const raw = req.cookies?.[TOKEN_NAME];
  return typeof raw === "string" ? raw : undefined;
}

export type AuthedRequest = Request & { auth?: AuthTokenPayload };

function readSessionVersion(payload: AuthTokenPayload): number | null {
  return typeof payload.sessionVersion === "number" && Number.isInteger(payload.sessionVersion)
    ? payload.sessionVersion
    : null;
}

async function loadSessionUser(payload: AuthTokenPayload): Promise<AuthTokenPayload | null> {
  const tokenVersion = readSessionVersion(payload);
  if (tokenVersion === null) return null;
  const user = await prisma.user.findUnique({
    where: { id: payload.sub },
    select: { id: true, email: true, role: true, isGuest: true, mustSetPassword: true, lockedUntil: true, sessionVersion: true, blockedAt: true }
  });
  if (!user) return null;
  if (user.isGuest || user.mustSetPassword) return null;
  if (user.blockedAt) return null;
  if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) return null;
  if (user.sessionVersion !== tokenVersion) return null;
  return { sub: user.id, role: user.role, email: user.email, sessionVersion: user.sessionVersion };
}

const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

/** Révoque cette session seulement. Renvoie l’utilisateur concerné. */
export async function revokeToken(token: string | undefined): Promise<string | null> {
  const session = await authenticateToken(token);
  if (!token || !session) return null;
  const { exp } = jwt.decode(token) as { exp?: number };
  await prisma.revokedSession.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  await prisma.revokedSession.createMany({
    data: [{ tokenHash: tokenHash(token), expiresAt: new Date(exp ? exp * 1000 : Date.now() + AUTH_COOKIE_MAX_AGE_MS) }],
    skipDuplicates: true
  });
  return session.sub;
}

/** Vérifie le JWT puis recharge l’utilisateur (invité / verrouillé / inconnu / session périmée refusés). */
export async function authenticateToken(token: string | undefined): Promise<AuthTokenPayload | null> {
  if (!token) return null;
  try {
    const payload = jwt.verify(token, getEnv().JWT_SECRET) as AuthTokenPayload;
    const session = await loadSessionUser(payload);
    if (!session) return null;
    const revoked = await prisma.revokedSession.findUnique({ where: { tokenHash: tokenHash(token) }, select: { tokenHash: true } });
    return revoked ? null : session;
  } catch {
    return null;
  }
}

export function readAuthCookieHeader(cookieHeader: string | undefined): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(";")) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    if (trimmed.slice(0, eq) !== TOKEN_NAME) continue;
    const value = trimmed.slice(eq + 1).trim();
    return value ? decodeURIComponent(value) : undefined;
  }
  return undefined;
}

export function optionalAuth(req: AuthedRequest, _res: Response, next: NextFunction) {
  const token = getTokenFromReq(req);
  if (!token) return next();
  void (async () => {
    const session = await authenticateToken(token);
    if (session) req.auth = session;
    next();
  })();
}

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const token = getTokenFromReq(req);
  if (!token) return res.status(401).json({ error: "UNAUTHENTICATED" });
  void (async () => {
    const session = await authenticateToken(token);
    if (!session) return res.status(401).json({ error: "UNAUTHENTICATED" });
    req.auth = session;
    next();
  })();
}

export function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
  requireAuth(req, res, () => {
    if (!isManagerRole(req.auth?.role)) return res.status(403).json({ error: "FORBIDDEN" });
    next();
  });
}

/** Réservé au rôle ADMIN (pas OWNER). */
export function requireSuperAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
  requireAuth(req, res, () => {
    if (req.auth?.role !== "ADMIN") return res.status(403).json({ error: "FORBIDDEN" });
    next();
  });
}
