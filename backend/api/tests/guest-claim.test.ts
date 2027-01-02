import { verifiedRequest } from "./verifiedRequest.js";
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/infra/db.js";
import { MailService } from "../src/modules/mail/mail.service.js";
import { createClient, createGuest, seedVisibleEstablishment, TEST_PASSWORD } from "./factories.js";
import { httpClient } from "./http.js";

const CLAIM_PASSWORD = "ClaimPass1";

function hashSetupToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function cookieHeader(res: { headers: Record<string, unknown> }): string {
  const cookies = res.headers["set-cookie"];
  return Array.isArray(cookies) ? cookies.join(";") : String(cookies ?? "");
}

function tokenFromUrl(url: string): string {
  return new URL(url).searchParams.get("token") ?? "";
}

function captureSetupLinks(): string[] {
  const links: string[] = [];
  const capture = async (payload: { resetUrl?: string; setupUrl?: string }) => {
    const url = payload.resetUrl ?? payload.setupUrl;
    if (url) links.push(url);
  };
  vi.spyOn(MailService.prototype, "sendPasswordReset").mockImplementation(capture);
  vi.spyOn(MailService.prototype, "sendGuestAccountClaim").mockImplementation(capture);
  return links;
}

describe("reprise de compte invité", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("la reprise par cookie sdg_anon et l’inscription sans lien échouent", async () => {
    await seedVisibleEstablishment();
    const guest = await createGuest("guest-cookie@test.local");

    const withCookie = await httpClient()
      .post("/api/auth/register")
      .set("Cookie", `sdg_anon=${guest.id}`)
      .send({
        email: guest.email,
        password: TEST_PASSWORD,
        profileName: "Pirate",
        phone: "0699999999"
      });

    expect(withCookie.status).toBe(200);
    expect(withCookie.body).toEqual({ ok: true });
    expect(cookieHeader(withCookie)).not.toContain("sdg_token=");

    const stillGuest = await prisma.user.findUniqueOrThrow({ where: { id: guest.id } });
    expect(stillGuest.isGuest).toBe(true);
    expect(stillGuest.profileName).toBe("Guest Test");

    const login = await httpClient().post("/api/auth/login").send({
      email: guest.email,
      password: TEST_PASSWORD
    });
    expect(login.status).toBe(401);
    expect(login.body).toEqual({ error: "INVALID_CREDENTIALS" });
  });

  it("l’inscription et l’oubli de mot de passe n’indiquent pas si l’e-mail existe", async () => {
    await seedVisibleEstablishment();
    const guest = await createGuest("guest-enum@test.local");
    const client = await createClient("client-enum@test.local");
    captureSetupLinks();

    const guestRegister = await httpClient().post("/api/auth/register").send({
      email: guest.email,
      password: TEST_PASSWORD
    });
    const clientRegister = await httpClient().post("/api/auth/register").send({
      email: client.email,
      password: TEST_PASSWORD
    });

    expect(guestRegister.status).toBe(200);
    expect(clientRegister.status).toBe(200);
    expect(guestRegister.body).toEqual({ ok: true });
    expect(clientRegister.body).toEqual({ ok: true });
    expect(cookieHeader(guestRegister)).not.toContain("sdg_token=");
    expect(cookieHeader(clientRegister)).not.toContain("sdg_token=");

    const guestForgot = await httpClient().post("/api/auth/forgot-password").send({ email: guest.email });
    const unknownForgot = await httpClient().post("/api/auth/forgot-password").send({
      email: "inconnu-enum@test.local"
    });
    expect(guestForgot.status).toBe(200);
    expect(unknownForgot.status).toBe(200);
    expect(guestForgot.body).toEqual({ ok: true });
    expect(unknownForgot.body).toEqual({ ok: true });
  });

  it("avec le lien, la reprise réussit ; le lien expire et ne sert qu’une fois", async () => {
    await seedVisibleEstablishment();
    const guest = await createGuest("guest-link@test.local");
    const links = captureSetupLinks();

    const pending = await httpClient().post("/api/auth/register").send({
      email: guest.email,
      password: TEST_PASSWORD,
      profileName: "Invité Repris"
    });
    expect(pending.status).toBe(200);
    expect(pending.body).toEqual({ ok: true });
    expect(links).toHaveLength(1);

    const token = tokenFromUrl(links[0]!);
    expect(token.length).toBeGreaterThanOrEqual(32);

    const claimed = await httpClient().post("/api/auth/setup-password").send({
      token,
      password: CLAIM_PASSWORD
    });
    expect(claimed.status).toBe(200);
    expect(claimed.body).toMatchObject({ email: guest.email, role: "CLIENT" });
    expect(cookieHeader(claimed)).toContain("sdg_token=");

    const row = await prisma.user.findUniqueOrThrow({ where: { id: guest.id } });
    expect(row.isGuest).toBe(false);
    expect(row.passwordSetupTokenHash).toBeNull();

    const reused = await httpClient().post("/api/auth/setup-password").send({
      token,
      password: CLAIM_PASSWORD
    });
    expect(reused.status).toBe(400);
    expect(reused.body).toEqual({ error: "TOKEN_INVALID" });

    const login = await httpClient().post("/api/auth/login").send({
      email: guest.email,
      password: CLAIM_PASSWORD
    });
    expect(login.status).toBe(200);
  });

  it("un lien expiré est refusé", async () => {
    await seedVisibleEstablishment();
    const guest = await createGuest("guest-expired@test.local");
    const token = "ab".repeat(32);
    await prisma.user.update({
      where: { id: guest.id },
      data: {
        passwordSetupTokenHash: hashSetupToken(token),
        passwordSetupExpires: new Date(Date.now() - 60_000)
      }
    });

    const expired = await httpClient().post("/api/auth/setup-password").send({
      token,
      password: CLAIM_PASSWORD
    });
    expect(expired.status).toBe(400);
    expect(expired.body).toEqual({ error: "TOKEN_EXPIRED" });

    const row = await prisma.user.findUniqueOrThrow({ where: { id: guest.id } });
    expect(row.isGuest).toBe(true);
  });

  it("forgotPassword envoie un lien utilisable à un invité", async () => {
    await seedVisibleEstablishment();
    const guest = await createGuest("guest-forgot@test.local");
    const links = captureSetupLinks();

    const forgot = await httpClient().post("/api/auth/forgot-password").send({ email: guest.email });
    expect(forgot.status).toBe(200);
    expect(forgot.body).toEqual({ ok: true });
    expect(links).toHaveLength(1);

    const claimed = await httpClient().post("/api/auth/setup-password").send({
      token: tokenFromUrl(links[0]!),
      password: CLAIM_PASSWORD
    });
    expect(claimed.status).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: guest.id } })).isGuest).toBe(false);
  });

  it("une demande anonyme ne modifie ni le nom ni le téléphone d’un invité existant", async () => {
    await seedVisibleEstablishment();
    const guest = await createGuest("guest-booking@test.local");
    await prisma.user.update({
      where: { id: guest.id },
      data: { profileName: "Nom Original", phone: "0600000000" }
    });

    const res = await verifiedRequest({
      startDate: "2027-06-01",
      endDate: "2027-06-03",
      name: "Pirate",
      email: guest.email,
      phone: "0699999999"
    });
    expect(res.status).toBe(200);
    expect(cookieHeader(res)).not.toContain("sdg_anon=");

    const row = await prisma.user.findUniqueOrThrow({ where: { id: guest.id } });
    expect(row.profileName).toBe("Nom Original");
    expect(row.phone).toBe("0600000000");
    expect(row.isGuest).toBe(true);
  });
});
