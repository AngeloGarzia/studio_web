/** Valeurs locales de test — jamais des secrets de production. */
export const DEFAULT_TEST_DATABASE_URL =
  "postgresql://sdg_test:sdg_test@127.0.0.1:55432/studio_grenadiers_test?schema=public";

export const TEST_ENV_DEFAULTS: Record<string, string> = {
  NODE_ENV: "test",
  APP_ORIGIN: "http://localhost:5173",
  TRUST_PROXY: "0",
  ACCESS_LOG_RETENTION_DAYS: "90",
  DATABASE_URL: DEFAULT_TEST_DATABASE_URL,
  JWT_SECRET: "test-jwt-secret-min-16",
  ADMIN_EMAIL: "admin-test@example.test",
  ADMIN_PASSWORD: "TestAdmin123!",
  SUBSCRIPTION_AMOUNT_CENTS: "10000",
  SUBSCRIPTION_PAYMENT_METHOD: "virement de test"
};

function databaseNameFromUrl(raw: string): string {
  const parsed = new URL(raw.replace(/^postgresql:/i, "http:").replace(/^postgres:/i, "http:"));
  return decodeURIComponent(parsed.pathname.replace(/^\//, "").split("/")[0] ?? "");
}

function looksLikeProductionHost(raw: string): boolean {
  const lower = raw.toLowerCase();
  if (lower.includes("render.com") || lower.includes("onrender.com")) return true;
  try {
    const parsed = new URL(raw.replace(/^postgresql:/i, "http:").replace(/^postgres:/i, "http:"));
    const host = parsed.hostname.toLowerCase();
    return host.includes("render.com") || host.includes("onrender.com");
  } catch {
    return false;
  }
}

export function isTestDatabaseUrl(raw: string | undefined): boolean {
  if (!raw || !raw.trim()) return false;
  try {
    return databaseNameFromUrl(raw).includes("_test");
  } catch {
    return false;
  }
}

/**
 * Refuse toute base dont le nom ne contient pas `_test`.
 * Empêche d’écrire dans `studio_grenadiers` ou une base distante mal nommée.
 */
export function assertTestDatabaseUrl(raw: string | undefined): void {
  if (!raw || !raw.trim()) {
    throw new Error("DATABASE_URL manquant : les tests API refusent de démarrer.");
  }

  let dbName: string;
  try {
    dbName = databaseNameFromUrl(raw);
  } catch {
    throw new Error("DATABASE_URL illisible : les tests API refusent de démarrer.");
  }

  if (!dbName.includes("_test")) {
    throw new Error(
      `Refus des tests : la base « ${dbName || "(vide)"} » n’est pas une base de test (le nom doit contenir _test).`
    );
  }

  if (looksLikeProductionHost(raw)) {
    throw new Error("Refus des tests : DATABASE_URL pointe vers un hôte de production.");
  }
}

/**
 * Isole le process de test de `.env` local.
 * Une URL déjà marquée `_test` est conservée (CI). Toute autre URL est remplacée,
 * sauf un hôte de production qui fait échouer le démarrage.
 */
export function applyTestEnvForTests(): void {
  const currentUrl = process.env.DATABASE_URL;
  if (currentUrl && looksLikeProductionHost(currentUrl)) {
    throw new Error("Refus des tests : DATABASE_URL pointe vers un hôte de production.");
  }

  for (const [key, value] of Object.entries(TEST_ENV_DEFAULTS)) {
    if (key === "DATABASE_URL") continue;
    if (!process.env[key] || process.env[key]!.trim() === "") {
      process.env[key] = value;
    }
  }

  if (!isTestDatabaseUrl(process.env.DATABASE_URL)) {
    process.env.DATABASE_URL = DEFAULT_TEST_DATABASE_URL;
  }

  process.env.TRUST_PROXY = "0";

  // SMTP réel du .env local : les tests restent en no-op.
  process.env.MAIL_HOST = "";
  process.env.MAIL_USERNAME = "";
  process.env.MAIL_PASSWORD = "";
  process.env.MAIL_SENDER = "";

  assertTestDatabaseUrl(process.env.DATABASE_URL);
}
