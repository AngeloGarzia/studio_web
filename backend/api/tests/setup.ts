import { afterAll, beforeEach, vi } from "vitest";
import { applyTestEnvForTests } from "./testEnv.js";

applyTestEnvForTests();

vi.mock("../src/infra/mail.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/infra/mail.js")>();
  const testMail = await import("./testMail.js");
  return {
    ...actual,
    createMailSender: () => testMail.createTestMailSender()
  };
});

const { prisma } = await import("../src/infra/db.js");
const { resetDb } = await import("./resetDb.js");
const { resetRateLimitBuckets } = await import("../src/middleware/rateLimit.js");
const { resetTestMailOutbox } = await import("./testMail.js");

const { settleDispatches } = await import("../src/modules/mail/mailOutbox.js");

beforeEach(async () => {
  await settleDispatches(300);
  resetRateLimitBuckets();
  resetTestMailOutbox();
  await resetDb();
});

afterAll(async () => {
  await prisma.$disconnect();
});
