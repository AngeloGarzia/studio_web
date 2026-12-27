import { describe, expect, it } from "vitest";
import { applyTestEnvForTests, assertTestDatabaseUrl } from "./testEnv.js";

describe("garde DATABASE_URL", () => {
  it("accepte une base dont le nom contient _test", () => {
    expect(() =>
      assertTestDatabaseUrl(
        "postgresql://sdg_test:sdg_test@127.0.0.1:55432/studio_grenadiers_test?schema=public"
      )
    ).not.toThrow();
  });

  it("refuse une base de développement locale", () => {
    expect(() =>
      assertTestDatabaseUrl("postgresql://postgres:postgres@localhost:5432/studio_grenadiers?schema=public")
    ).toThrow(/_test/);
  });

  it("réécrit une URL locale de dev vers la base de test", () => {
    const previous = process.env.DATABASE_URL;
    process.env.DATABASE_URL = "postgresql://postgres:postgres@localhost:5432/studio_grenadiers?schema=public";
    applyTestEnvForTests();
    expect(process.env.DATABASE_URL).toContain("studio_grenadiers_test");
    process.env.DATABASE_URL = previous;
  });
});
