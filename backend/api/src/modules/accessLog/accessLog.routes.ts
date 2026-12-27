import { Router } from "express";
import { requireSuperAdmin } from "../../middleware/auth.js";
import type { AccessLogController } from "./accessLog.controller.js";

export function createAccessLogRouter(controller: AccessLogController): Router {
  const r = Router();
  r.post("/public/ping", controller.ping);
  r.get("/admin/access-logs", requireSuperAdmin, controller.list);
  return r;
}
