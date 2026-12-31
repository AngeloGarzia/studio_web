import { defineConfig } from "vitest/config";
import { DEFAULT_TEST_DATABASE_URL, TEST_ENV_DEFAULTS, isTestDatabaseUrl } from "./tests/testEnv.js";

export default defineConfig({
  // Ne pas charger backend/api/.env (base de dev). Les tests injectent leurs propres variables.
  envDir: "./tests",
  test: {
    environment: "node",
    env: {
      ...TEST_ENV_DEFAULTS,
      // En CI, DATABASE_URL pointe déjà vers la base de test du service Postgres
      // (localhost:5432) : la conserver au lieu de l'écraser avec le port Docker local.
      DATABASE_URL: isTestDatabaseUrl(process.env.DATABASE_URL)
        ? process.env.DATABASE_URL!
        : DEFAULT_TEST_DATABASE_URL
    },
    globalSetup: ["./tests/globalSetup.ts"],
    setupFiles: ["./tests/loadEnv.ts", "./tests/setup.ts"],
    include: ["tests/**/*.test.ts"],
    fileParallelism: false,
    maxWorkers: 1,
    testTimeout: 20_000,
    hookTimeout: 30_000
  }
});
