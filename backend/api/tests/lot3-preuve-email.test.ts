import { afterEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/infra/db.js";
import { MailService } from "../src/modules/mail/mail.service.js";
import { createClient, createGuest, seedVisibleEstablishment, TEST_PASSWORD } from "./factories.js";
import { httpClient } from "./http.js";
import { getTestMailOutbox } from "./testMail.js";

afterEach(() => vi.restoreAllMocks());
const cookies = (res: { headers: Record<string, unknown> }) => String(res.headers["set-cookie"] ?? "");
const body = (email: string, extra: object = {}) => ({ startDate: "2030-06-10", endDate: "2030-06-12", name: "Visiteur", email, phone: "0601020304", ...extra });
const ask = (email: string, extra: object = {}) => httpClient().post("/api/public/booking-request").send(body(email, extra));
const codeFor = (email: string) => {
  const mail = getTestMailOutbox().filter((m) => m.to[0]!.email === email).at(-1);
  return /\b(\d{6})\b/.exec(mail?.text ?? "")?.[1] ?? "absent";
};
const wrong = (code: string) => (code === "000000" ? "111111" : "000000");

describe("lot3.1 preuve d’e-mail à l’inscription", () => {
  it("inscription : même réponse pour adresse neuve, invitée ou prise, aucune session ni mot de passe imposé", async () => {
    await seedVisibleEstablishment();
    const guest = await createGuest();
    const client = await createClient();
    for (const email of ["neuf@test.local", guest.email, client.email]) {
      const res = await httpClient().post("/api/auth/register").send({ email, password: "Squat12345!" });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ok: true });
      expect(cookies(res)).not.toContain("sdg_token=");
      expect((await httpClient().post("/api/auth/login").send({ email, password: "Squat12345!" })).status).toBe(401);
    }
    const mail = getTestMailOutbox().find((m) => m.to[0]!.email === "neuf@test.local");
    const token = /token=([\w-]+)/.exec(mail?.text ?? "")?.[1];
    const done = await httpClient().post("/api/auth/setup-password").send({ token, password: TEST_PASSWORD });
    expect(done.status).toBe(200);
    expect(cookies(done)).toContain("sdg_token=");
  });

  it("inscriptions simultanées et échec d’envoi ne révèlent rien", async () => {
    await seedVisibleEstablishment();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const both = await Promise.all([1, 2].map(() => httpClient().post("/api/auth/register").send({ email: "race@test.local", password: TEST_PASSWORD })));
    expect(both.map((r) => r.body)).toEqual([{ ok: true }, { ok: true }]);
    const client = await createClient();
    vi.spyOn(MailService.prototype, "sendPasswordReset").mockRejectedValue(new Error("down"));
    const res = await httpClient().post("/api/auth/forgot-password").send({ email: client.email });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });
});

describe("lot3.1 R1 preuve d’e-mail à la demande", () => {
  it("R1 : sans code, réponse identique quel que soit le compte et aucune écriture", async () => {
    await seedVisibleEstablishment();
    const guest = await createGuest();
    const client = await createClient();
    const blocked = await createGuest("blocked@test.local");
    await prisma.user.update({ where: { id: blocked.id }, data: { blockedAt: new Date() } });
    for (const email of ["neuf@test.local", guest.email, client.email, blocked.email]) {
      const res = await ask(email);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ ok: true, verificationRequired: true });
      const bad = await ask(email, { verificationCode: wrong(codeFor(email)) });
      expect(bad.body).toEqual({ error: "EMAIL_CODE_INVALID" });
    }
    expect(await prisma.booking.count()).toBe(0);
    expect(await prisma.user.count()).toBe(3);
  });

  it("R1 : le code est lié à l’adresse, haché, à usage unique même en concurrence", async () => {
    await seedVisibleEstablishment();
    await ask("a@test.local");
    await ask("b@test.local");
    const code = codeFor("a@test.local");
    expect(JSON.stringify(await prisma.$queryRawUnsafe('SELECT * FROM "EmailProof"'))).not.toContain(`"${code}"`);
    if (codeFor("b@test.local") !== code) expect((await ask("b@test.local", { verificationCode: code })).status).toBe(400);
    const both = await Promise.all([1, 2].map(() => ask("A@test.local", { verificationCode: code })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 400]);
    expect(await prisma.booking.count()).toBe(1);
  });

  it("R1 : code expiré, essais épuisés et envois répétés sont refusés", async () => {
    await seedVisibleEstablishment();
    await ask("a@test.local");
    const code = codeFor("a@test.local");
    for (let i = 0; i < 5; i++) await ask("a@test.local", { verificationCode: wrong(code) });
    expect((await ask("a@test.local", { verificationCode: code })).status).toBe(400);
    await ask("b@test.local");
    const late = codeFor("b@test.local");
    await prisma.$executeRawUnsafe(`UPDATE "EmailProof" SET "expiresAt" = now() - interval '1 day'`);
    expect((await ask("b@test.local", { verificationCode: late })).status).toBe(400);
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await ask("c@test.local")).status);
    expect(statuses.at(-1)).toBe(429);
    expect(await prisma.booking.count()).toBe(0);
  });

  it("E3 : le code part en anglais pour un visiteur anglophone", async () => {
    await seedVisibleEstablishment();
    await ask("en@test.local", { locale: "en" });
    expect(getTestMailOutbox()[0]?.subject).toMatch(/code/i);
    expect(getTestMailOutbox()[0]?.text).toContain("Your");
  });
});
