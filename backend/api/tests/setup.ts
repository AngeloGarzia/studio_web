import { afterAll, beforeEach } from "vitest";
import { applyTestEnvForTests } from "./testEnv.js";

applyTestEnvForTests();

const { prisma } = await import("../src/infra/db.js");
const { resetDb } = await import("./resetDb.js");

beforeEach(async () => {
  await resetDb();
});

afterAll(async () => {
  await prisma.$disconnect();
});
