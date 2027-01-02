import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import { getEnv } from "./config/env.js";
import { getAppOrigins } from "./config/appOrigin.js";
import { optionalAuth } from "./middleware/auth.js";
import { establishmentContext } from "./middleware/establishment.js";
import { logAccess } from "./middleware/accessLog.js";
import { errorHandler } from "./middleware/errorHandler.js";
import { securityHeaders, sensitiveRateLimits } from "./middleware/security.js";
import { requireTrustedOrigin } from "./middleware/origin.js";
import type { AppRouters } from "./compositionRoot.js";

const SECRET_HASH_FIELDS = new Set(["passwordHash", "passwordSetupTokenHash", "priceDecisionTokenHash", "extensionTokenHash", "codeHash", "tokenHash"]);

export function createApp(routers: AppRouters) {
  const allowedOrigins = new Set(getAppOrigins());
  const app = express();
  const trustProxy = getEnv().TRUST_PROXY;

  app.set("trust proxy", trustProxy === 0 ? false : trustProxy);
  app.disable("x-powered-by");
  // Aucune empreinte de secret ne sort de l’API, quelle que soit la route.
  app.set("json replacer", (key: string, value: unknown) => (SECRET_HASH_FIELDS.has(key) ? undefined : value));
  app.use(securityHeaders);
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin || allowedOrigins.has(origin)) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: true
    })
  );
  app.use(requireTrustedOrigin);
  app.use(express.json({ limit: "5mb" }));
  app.use(cookieParser());

  const api = express.Router();
  api.use(sensitiveRateLimits);
  api.use(optionalAuth);
  api.use(establishmentContext);
  api.use(logAccess);

  app.get("/sitemap.xml", (req, res, next) => {
    req.url = "/public/sitemap.xml";
    routers.establishment(req, res, next);
  });
  app.get("/robots.txt", (req, res, next) => {
    req.url = "/public/robots.txt";
    routers.establishment(req, res, next);
  });

  api.use(routers.health);
  api.use(routers.auth);
  api.use(routers.establishment);
  api.use(routers.accessLog);
  api.use(routers.settings);
  api.use(routers.ancillaryFee);
  api.use(routers.stayPromo);
  api.use(routers.pricing);
  api.use(routers.booking);
  api.use(routers.calendar);
  api.use(routers.portfolio);
  api.use(routers.chat);
  api.use(routers.compliance);
  api.use(routers.ical);

  app.use("/api", api);
  app.use(errorHandler);

  return app;
}
