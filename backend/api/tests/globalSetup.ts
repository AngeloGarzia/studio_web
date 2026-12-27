import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import { applyTestEnvForTests } from "./testEnv.js";

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(apiRoot, "package.json"));
const prismaCli = require.resolve("prisma/build/index.js");

function runPrisma(args: string[]): void {
  execFileSync(process.execPath, [prismaCli, ...args], {
    cwd: apiRoot,
    env: { ...process.env },
    stdio: "inherit"
  });
}

async function waitForDatabase(): Promise<void> {
  const deadline = Date.now() + 30_000;
  let lastError: unknown;
  while (Date.now() < deadline) {
    const prisma = new PrismaClient();
    try {
      await prisma.$queryRaw`SELECT 1`;
      await prisma.$disconnect();
      return;
    } catch (error) {
      lastError = error;
      await prisma.$disconnect().catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  const detail = lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(
    `Postgres de test injoignable sur DATABASE_URL. Lancez : docker compose up -d postgres\n${detail}`
  );
}

export default async function globalSetup(): Promise<void> {
  applyTestEnvForTests();
  await waitForDatabase();
  runPrisma(["migrate", "deploy"]);
}
