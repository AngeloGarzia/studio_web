import { afterEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/infra/db.js";
import { resetRateLimitBuckets } from "../src/middleware/rateLimit.js";
import { MailService } from "../src/modules/mail/mail.service.js";
import { createClient, seedVisibleEstablishment } from "./factories.js";
import { httpClient } from "./http.js";
import { getTestMailOutbox } from "./testMail.js";

const V = "victime@test.local";
const register = (email: string) => { resetRateLimitBuckets(); return httpClient().post("/api/auth/register").send({ email }); };
const forgot = (email: string) => { resetRateLimitBuckets(); return httpClient().post("/api/auth/forgot-password").send({ email }); };
const ask = (email: string) => { resetRateLimitBuckets(); return httpClient().post("/api/public/booking-request").send({ startDate: "2030-06-10", endDate: "2030-06-12", name: "V", email, phone: "0611111111" }); };
const later = (min: number) => { const t = Date.now() + min * 60_000; vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(t); };
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe("5 : plafond e-mail", () => {
  it("plus-addressing : un seul plafond pour la même boîte, sans compte créé au-delà", async () => {
    await seedVisibleEstablishment();
    for (let i = 1; i <= 4; i++) expect((await register(`victime+${i}@test.local`)).body).toEqual({ ok: true });
    await register(V);
    expect(getTestMailOutbox()).toHaveLength(1);
    expect(await prisma.user.count()).toBe(1);
  });

  it("plus-addressing : plafond horaire des codes partagé, code lié à l’adresse exacte", async () => {
    await seedVisibleEstablishment();
    for (let i = 1; i <= 5; i++) expect((await ask(`victime+${i}@test.local`)).status).toBe(200);
    expect((await ask("victime+6@test.local")).status).toBe(429);
    expect((await ask(V)).status).toBe(429);
    expect((await ask("autre@test.local")).status).toBe(200);
    const verificationCode = /\b(\d{6})\b/.exec(getTestMailOutbox()[0]!.text)![1];
    const other = await httpClient().post("/api/public/booking-request").send({ startDate: "2030-06-10", endDate: "2030-06-12", name: "V", email: V, phone: "0611111111", verificationCode });
    expect(other.body.error).toBe("EMAIL_CODE_INVALID");
  });

  it("trois inscriptions espacées sur un compte réel ne consomment rien", async () => {
    await seedVisibleEstablishment();
    await createClient(V);
    for (let i = 0; i < 3; i++) { await register(V); later(6); }
    expect(getTestMailOutbox()).toHaveLength(0);
    expect(await prisma.authMailQuota.count()).toBe(0);
    await forgot(V);
    expect(getTestMailOutbox()).toHaveLength(1);
  });

  it("adresse inconnue puis envoi refusé avant mise en file : quota rendu", async () => {
    await seedVisibleEstablishment();
    vi.spyOn(console, "error").mockImplementation(() => {});
    await forgot(V);
    expect(await prisma.authMailQuota.count()).toBe(0);
    await createClient(V);
    vi.spyOn(MailService.prototype, "sendPasswordReset").mockRejectedValueOnce(new Error("file"));
    await forgot(V);
    await forgot(V);
    expect(getTestMailOutbox()).toHaveLength(1);
    later(6);
    vi.spyOn(MailService.prototype, "sendPasswordReset").mockRejectedValueOnce(new Error("file"));
    await forgot(V);
    await forgot(V);
    expect(getTestMailOutbox()).toHaveLength(2);
  });

  it("code non parti : le plafond des codes n’est pas consommé", async () => {
    await seedVisibleEstablishment();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const spy = vi.spyOn(MailService.prototype, "sendNotice").mockRejectedValue(new Error("down"));
    for (let i = 0; i < 6; i++) expect((await ask(V)).status).toBe(502);
    spy.mockRestore();
    expect((await ask(V)).status).toBe(200);
  });
});
