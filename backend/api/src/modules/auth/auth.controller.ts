import type { Response } from "express";
import { clearAuthCookie, setAuthCookie, type AuthedRequest } from "../../middleware/auth.js";
import { asyncHandler } from "../../shared/http.js";
import { ForgotPasswordBodySchema, LoginBodySchema, RegisterBodySchema, SetupPasswordBodySchema } from "./auth.dto.js";
import type { AuthService } from "./auth.service.js";
import { localeFromRequest, parseUiLocale } from "../../shared/uiLocale.js";
import { z } from "zod";

export class AuthController {
  constructor(private readonly auth: AuthService) {}

  login = asyncHandler(async (req, res) => {
    const body = LoginBodySchema.parse(req.body);
    const result = await this.auth.login(body);
    setAuthCookie(res, result.token);
    return res.json(result.user);
  });

  logout = asyncHandler(async (_req, res) => {
    clearAuthCookie(res);
    return res.json({ ok: true });
  });

  register = asyncHandler(async (req, res) => {
    const body = RegisterBodySchema.parse(req.body);
    const result = await this.auth.register(body, localeFromRequest(req));
    if ("token" in result) {
      setAuthCookie(res, result.token);
      return res.json(result.user);
    }
    return res.json(result);
  });

  setupPassword = asyncHandler(async (req, res) => {
    const body = SetupPasswordBodySchema.parse(req.body);
    const result = await this.auth.setupPassword(body);
    setAuthCookie(res, result.token);
    return res.json(result.user);
  });

  forgotPassword = asyncHandler(async (req, res) => {
    const body = ForgotPasswordBodySchema.parse(req.body);
    return res.json(await this.auth.forgotPassword(body, localeFromRequest(req)));
  });

  me = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const user = await this.auth.me(req.auth!.sub);
    return res.json(user);
  });

  saveLocale = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const body = z.object({ locale: z.enum(["fr", "en"]) }).parse(req.body);
    await this.auth.savePreferredLocale(req.auth!.sub, parseUiLocale(body.locale));
    return res.json({ ok: true });
  });
}
