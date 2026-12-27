import { defineConfig } from "vitest/config";
import { TEST_ENV_DEFAULTS } from "./tests/testEnv.js";

export default defineConfig({
  // Ne pas charger backend/api/.env (base de dev). Les tests injectent leurs propres variables.
  envDir: "./tests",
  test: {
    environment: "node",
    env: TEST_ENV_DEFAULTS,
    globalSetup: ["./tests/globalSetup.ts"],
    setupFiles: ["./tests/loadEnv.ts", "./tests/setup.ts"],
    include: ["tests/**/*.test.ts"],
    fileParallelism: false,
    maxWorkers: 1,
    testTimeout: 20_000,
    hookTimeout: 30_000
  }
});
