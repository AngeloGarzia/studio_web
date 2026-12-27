import { describe, expect, it } from "vitest";
import { createAdmin, seedVisibleEstablishment, TEST_PASSWORD } from "./factories.js";
import { cookieClient, httpClient, loginCookieClient } from "./http.js";

describe("smoke API", () => {
  it("GET /api/health répond ok sur une base vide", async () => {
    const res = await httpClient().get("/api/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it("POST /api/auth/login pose le cookie de session", async () => {
    await seedVisibleEstablishment();
    const admin = await createAdmin();

    const res = await httpClient().post("/api/auth/login").send({
      email: admin.email,
      password: TEST_PASSWORD
    });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ email: admin.email, role: "ADMIN" });
    const cookies = res.headers["set-cookie"];
    const cookieHeader = Array.isArray(cookies) ? cookies.join(";") : String(cookies ?? "");
    expect(cookieHeader).toContain("sdg_token=");
  });

  it("GET /api/public/calendar répond après un établissement visible", async () => {
    await seedVisibleEstablishment();

    const res = await httpClient().get("/api/public/calendar").query({
      from: "2026-01-01",
      to: "2026-01-31"
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      bookings: [],
      blocks: [],
      dayConfigs: []
    });
  });
});

describe("client HTTP authentifié par cookie", () => {
  it("GET /api/me après login admin", async () => {
    await seedVisibleEstablishment();
    const admin = await createAdmin();
    const agent = await loginCookieClient(admin);

    const res = await agent.get("/api/me");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ email: admin.email, role: "ADMIN" });
  });

  it("un agent sans login n’accède pas à /api/me", async () => {
    await seedVisibleEstablishment();
    const res = await cookieClient().get("/api/me");
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: "UNAUTHENTICATED" });
  });
});
