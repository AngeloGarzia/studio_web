import { afterEach, describe, expect, it, vi } from "vitest";
import jwt from "jsonwebtoken";
import { prisma } from "../src/infra/db.js";
import { MailService } from "../src/modules/mail/mail.service.js";
import { createAdmin, createClient, seedVisibleEstablishment, TEST_PASSWORD } from "./factories.js";
import { httpClient, loginCookieClient, rawHttpClient } from "./http.js";

const NEW_PASSWORD = "NewPass123!";
const APP_ORIGIN = "http://localhost:5173";

function cookieHeader(res: { headers: Record<string, unknown> }): string {
  const cookies = res.headers["set-cookie"];
  return Array.isArray(cookies) ? cookies.join(";") : String(cookies ?? "");
}

function tokenFromCookie(header: string): string {
  const match = /(?:^|;\s*)sdg_token=([^;]+)/.exec(header);
  return match?.[1] ? decodeURIComponent(match[1]) : "";
}

function captureResetLinks(): string[] {
  const links: string[] = [];
  vi.spyOn(MailService.prototype, "sendPasswordReset").mockImplementation(async (payload: { resetUrl?: string }) => {
    if (payload.resetUrl) links.push(payload.resetUrl);
  });
  return links;
}

describe("durcissement auth et requêtes", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("un X-Forwarded-For variable ne contourne plus la limite de login", async () => {
    await seedVisibleEstablishment();

    let lastStatus = 0;
    for (let i = 0; i < 21; i += 1) {
      const res = await httpClient()
        .post("/api/auth/login")
        .set("X-Forwarded-For", `203.0.113.${i + 1}`)
        .send({ email: `xff-${i}@test.local`, password: "wrong-password" });
      lastStatus = res.status;
      if (res.status === 429) break;
    }

    expect(lastStatus).toBe(429);
  });

  it("refuse une origine inconnue ou absente sur les écritures", async () => {
    await seedVisibleEstablishment();
    const admin = await createAdmin("admin-origin@test.local");
    await loginCookieClient(admin);

    const missing = await rawHttpClient().post("/api/auth/logout");
    expect(missing.status).toBe(403);

    const unknown = await rawHttpClient()
      .post("/api/auth/login")
      .set("Origin", "https://evil.example")
      .send({ email: admin.email, password: TEST_PASSWORD });
    expect(unknown.status).toBe(403);

    const multipart = await rawHttpClient()
      .post("/api/admin/bookings/booking-missing/quittance")
      .attach("attachments", Buffer.from("%PDF-1.4"), "piece.pdf");
    expect(multipart.status).toBe(403);

    const allowed = await rawHttpClient()
      .post("/api/auth/logout")
      .set("Origin", APP_ORIGIN);
    expect(allowed.status).toBe(200);
  });

  it("refuse l’ancien jeton après un changement de mot de passe", async () => {
    await seedVisibleEstablishment();
    const client = await createClient("client-session@test.local");
    const links = captureResetLinks();

    const login = await httpClient().post("/api/auth/login").send({
      email: client.email,
      password: TEST_PASSWORD
    });
    expect(login.status).toBe(200);
    const oldCookie = cookieHeader(login);
    expect(oldCookie).toContain("sdg_token=");

    const before = await httpClient().get("/api/me").set("Cookie", oldCookie);
    expect(before.status).toBe(200);

    const forgot = await httpClient().post("/api/auth/forgot-password").send({ email: client.email });
    expect(forgot.status).toBe(200);
    expect(links).toHaveLength(1);
    const token = new URL(links[0]!).searchParams.get("token") ?? "";

    const changed = await httpClient().post("/api/auth/setup-password").send({
      token,
      password: NEW_PASSWORD
    });
    expect(changed.status).toBe(200);
    const newCookie = cookieHeader(changed);

    const stale = await httpClient().get("/api/me").set("Cookie", oldCookie);
    expect(stale.status).toBe(401);
    expect(stale.body).toEqual({ error: "UNAUTHENTICATED" });

    const fresh = await httpClient().get("/api/me").set("Cookie", newCookie);
    expect(fresh.status).toBe(200);
    expect(fresh.body).toMatchObject({ email: client.email });

    const payload = jwt.decode(tokenFromCookie(oldCookie)) as { sessionVersion?: number } | null;
    expect(payload?.sessionVersion).toBe(0);

    const row = await prisma.user.findUniqueOrThrow({ where: { id: client.id } });
    expect(row.sessionVersion).toBe(1);
  });

  it("refuse un JWT sans version de session", async () => {
    await seedVisibleEstablishment();
    const client = await createClient("client-legacy-jwt@test.local");
    const legacy = jwt.sign(
      { sub: client.id, role: client.role, email: client.email },
      process.env.JWT_SECRET!,
      { expiresIn: "7d" }
    );

    const res = await httpClient().get("/api/me").set("Cookie", `sdg_token=${legacy}`);
    expect(res.status).toBe(401);
  });

  it("refuse un envoi portfolio au-dessus de la taille maximale", async () => {
    await seedVisibleEstablishment();
    const admin = await createAdmin("admin-s3-size@test.local");
    const agent = await loginCookieClient(admin);

    const res = await agent.post("/api/admin/portfolio/upload").send({
      type: "image",
      filename: "trop-gros.jpg",
      contentType: "image/jpeg",
      byteSize: 15 * 1024 * 1024 + 1
    });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "FILE_TOO_LARGE" });
  });
});
