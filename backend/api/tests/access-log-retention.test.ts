import { describe, expect, it } from "vitest";
import { prisma } from "../src/infra/db.js";
import { purgeExpiredAccessLogs } from "../src/modules/accessLog/accessLogRetention.js";

describe("purge des journaux d’accès", () => {
  it("supprime les lignes plus anciennes que la durée configurée et conserve les récentes", async () => {
    const now = new Date("2026-12-27T12:00:00.000Z");
    await prisma.accessLog.create({
      data: {
        createdAt: new Date("2026-09-01T12:00:00.000Z"),
        method: "GET",
        path: "/api/health",
        ip: "203.0.113.10"
      }
    });
    await prisma.accessLog.create({
      data: {
        createdAt: new Date("2026-12-20T12:00:00.000Z"),
        method: "GET",
        path: "/api/public/calendar",
        ip: "203.0.113.11"
      }
    });

    const deleted = await purgeExpiredAccessLogs({ retentionDays: 90, now });
    expect(deleted).toBe(1);

    const remaining = await prisma.accessLog.findMany({ orderBy: { createdAt: "asc" } });
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.path).toBe("/api/public/calendar");
  });
});
