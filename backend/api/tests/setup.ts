import { afterAll, beforeEach } from "vitest";
import { applyTestEnvForTests } from "./testEnv.js";

applyTestEnvForTests();

const { prisma } = await import("../src/infra/db.js");
const { resetDb } = await import("./resetDb.js");
const { resetRateLimitBuckets } = await import("../src/middleware/rateLimit.js");
const { resetTestMailOutbox } = await import("../src/infra/mail.js");

beforeEach(async () => {
  resetRateLimitBuckets();
  resetTestMailOutbox();
  await resetDb();
});

afterAll(async () => {
  await prisma.$disconnect();
});
