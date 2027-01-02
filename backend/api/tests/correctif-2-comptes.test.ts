import { afterEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/infra/db.js";
import { resetRateLimitBuckets } from "../src/middleware/rateLimit.js";
import { ensureAdmin } from "../src/bootstrap/ensureAdmin.js";
import { AuthService } from "../src/modules/auth/auth.service.js";
import { PrismaAuthRepository } from "../src/modules/auth/auth.repository.js";
import { PrismaBookingRepository } from "../src/modules/booking/booking.repository.js";
import { MailService } from "../src/modules/mail/mail.service.js";
import { settleDispatches } from "../src/modules/mail/mailOutbox.js";
import { PrismaSettingsRepository } from "../src/modules/settings/settings.repository.js";
import { makeSetupToken } from "../src/shared/password.js";
import { createAdmin, createClient, createGuest, createOwnerA, seedVisibleEstablishment, TEST_PASSWORD } from "./factories.js";
import { httpClient, loginCookieClient } from "./http.js";
import { getTestMailOutbox } from "./testMail.js";
import { verifiedRequest } from "./verifiedRequest.js";

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
const V = "victime@test.local";
const register = (email: string, extra: object = {}) => httpClient().post("/api/auth/register").send({ email, ...extra });
const forgot = (email: string) => httpClient().post("/api/auth/forgot-password").send({ email });
const mails = (to: string) => getTestMailOutbox().filter((m) => m.to[0]!.email.toLowerCase() === to);
const tokens = (to: string) => mails(to).map((m) => /token=([\w-]+)/.exec(m.text)?.[1]).filter(Boolean) as string[];
const details = (token: string) => httpClient().post("/api/auth/setup-password/details").send({ token });
const setup = (token: string, extra: object = {}) => httpClient().post("/api/auth/setup-password").send({ token, password: TEST_PASSWORD, ...extra });
const user = (email = V) => prisma.user.findUniqueOrThrow({ where: { email } });
const stay = { startDate: "2030-06-10", endDate: "2030-06-12", name: "Vraie Victime", email: V, phone: "0611111111" };
const later = (min: number) => { const t = Date.now() + min * 60_000; vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(t); };

describe("correctif 2 : squat et bombardement", () => {
  it("attaquant puis victime : rien de l’attaquant n’est stocké, proposé ni conservé", async () => {
    await seedVisibleEstablishment();
    await register(V, { profileName: "Attaquant", phone: "0699999999" });
    expect(await user()).toMatchObject({ profileName: null, phone: null });
    later(10);
    await register(V, { profileName: "Victime", phone: "0611111111" });
    expect(JSON.stringify(mails(V))).not.toContain("Attaquant");
    const token = tokens(V).at(-1)!;
    expect((await details(token)).body).toEqual({ confirmProfile: true, profileName: "", phone: "" });
    expect((await setup(token)).status).toBe(200);
    expect(await user()).toMatchObject({ isGuest: false, profileName: null, phone: null, firstName: null, lastName: null, residenceAddress: null });
  });

  it("attaquant puis demande prouvée de la victime : ses coordonnées sont retenues", async () => {
    await seedVisibleEstablishment();
    await register(V, { profileName: "Attaquant", phone: "0699999999" });
    expect((await verifiedRequest(stay)).status).toBe(200);
    expect(await user()).toMatchObject({ profileName: "Vraie Victime", phone: "0611111111" });
  });

  it("attaquant puis saisie d’un propriétaire : invitation seulement, coordonnées retenues après acceptation de la victime", async () => {
    const w = await createOwnerA();
    await register(V, { profileName: "Attaquant", phone: "0699999999" });
    const agent = await loginCookieClient(w.owner);
    const res = await agent.post("/api/admin/bookings").send({ startDate: "2030-06-10", endDate: "2030-06-12", client: { firstName: "Vraie", lastName: "Victime", email: V, phone: "0611111111" } });
    expect(res.status).toBe(201);
    expect(res.body.invitation.status).toBe("PENDING_ACCEPTANCE");
    expect(await user()).toMatchObject({ profileName: null, phone: null });
    const mail = mails(V).at(-1)!;
    const match = mail.text!.match(/invitation=([^&\s]+)&token=([^\s]+)/)!;
    const accepted = await httpClient().post(`/api/public/client-invitations/${match[1]}/decision`).send({
      token: decodeURIComponent(match[2]!), accept: true, firstName: "Vraie", lastName: "Victime", phone: "0611111111"
    });
    expect(accepted.status).toBe(200);
    expect(await user()).toMatchObject({ profileName: "Vraie Victime", phone: "0611111111" });
  });

  it("coordonnées cachées : l’adresse non confirmée est effacée même si le nom est repris", async () => {
    await seedVisibleEstablishment();
    const g = await createGuest(V);
    const tok = makeSetupToken();
    await prisma.user.update({ where: { id: g.id }, data: { profileName: "Jean Dupont", firstName: "Jean", lastName: "Dupont", residenceAddress: "1 rue Tiers", passwordSetupTokenHash: tok.hash, passwordSetupExpires: new Date(Date.now() + 3_600_000) } });
    expect((await details(tok.token)).body.residenceAddress).toBe("1 rue Tiers");
    await setup(tok.token, { profileName: "Jean Dupont" });
    expect(await user()).toMatchObject({ profileName: "Jean Dupont", residenceAddress: null });
  });

  it.each([["inscription", register], ["oubli", forgot]] as const)("%s en boucle : envois plafonnés et premier lien toujours valide", async (_n, call) => {
    await seedVisibleEstablishment();
    await createGuest(V);
    await call(V);
    const first = tokens(V)[0]!;
    for (let i = 0; i < 6; i++) {
      resetRateLimitBuckets();
      expect((await call(i % 2 ? V.toUpperCase() : V)).body).toEqual({ ok: true });
    }
    expect(tokens(V)).toHaveLength(1);
    for (let i = 0; i < 8; i++) {
      later(6);
      resetRateLimitBuckets();
      await call(V);
    }
    expect(tokens(V).length).toBeGreaterThan(1);
    expect(tokens(V).length).toBeLessThanOrEqual(5);
    expect(new Set(tokens(V))).toEqual(new Set([first]));
    expect(JSON.stringify(await user())).not.toContain(first);
    expect((await setup(first)).status).toBe(200);
  });

  it("une confirmation de réservation n’invalide pas le lien déjà reçu", async () => {
    const w = await createOwnerA();
    await createGuest(V);
    await forgot(V);
    const first = tokens(V)[0]!;
    const b = await verifiedRequest(stay);
    const agent = await loginCookieClient(w.owner);
    expect((await agent.post(`/api/admin/bookings/${b.body.bookingId}/status`).send({ status: "CONFIRMED" })).status).toBe(200);
    expect(tokens(V)).toHaveLength(2);
    expect((await setup(first)).status).toBe(200);
  });

  it("timing : la réponse n’attend ni la lecture du compte ni l’envoi", async () => {
    await seedVisibleEstablishment();
    const c = await createClient();
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const repo = new PrismaAuthRepository(prisma);
    const find = repo.findByEmailNormalized.bind(repo);
    vi.spyOn(repo, "findByEmailNormalized").mockImplementation(async (e) => { await gate; return find(e); });
    const auth = new AuthService(repo, new MailService({ enabled: true, send: async () => {} }, new PrismaSettingsRepository(prisma)));
    const race = (p: Promise<unknown>) => Promise.race([p, new Promise((r) => setTimeout(() => r("bloqué"), 500))]);
    try {
      expect(await race(auth.register({ email: V }))).toEqual({ ok: true });
      expect(await race(auth.forgotPassword({ email: c.email }))).toEqual({ ok: true });
    } finally {
      release();
      await settleDispatches(5000);
    }
  });

  it("un échec en aval ne consomme pas le code", async () => {
    await seedVisibleEstablishment();
    await httpClient().post("/api/public/booking-request").send(stay);
    const verificationCode = /\b(\d{6})\b/.exec(mails(V)[0]!.text)![1];
    vi.spyOn(PrismaBookingRepository.prototype, "createBooking").mockRejectedValueOnce(new Error("aval"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await httpClient().post("/api/public/booking-request").send({ ...stay, verificationCode })).status).toBeGreaterThanOrEqual(400);
    expect((await httpClient().post("/api/public/booking-request").send({ ...stay, verificationCode })).status).toBe(200);
    expect((await httpClient().post("/api/public/booking-request").send({ ...stay, verificationCode })).status).toBe(400);
  });

  it("casse : connexion, oubli, admin initial et création de compte ignorent la casse", async () => {
    await createOwnerA();
    const c = await createClient("Mixte@Test.Local");
    expect((await httpClient().post("/api/auth/login").send({ email: "mixte@test.local", password: c.password })).status).toBe(200);
    await forgot("MIXTE@test.local");
    expect(tokens("mixte@test.local")).toHaveLength(1);
    // « _ » n’est pas un joker.
    await createClient("aXb@test.local");
    await forgot("a_b@test.local");
    expect(tokens("axb@test.local")).toHaveLength(0);
    await createAdmin("Admin-Test@Example.test");
    await ensureAdmin(prisma);
    expect(await prisma.user.count({ where: { role: "ADMIN" } })).toBe(1);
    const admin = await loginCookieClient(await createAdmin("root@test.local"));
    const w = await prisma.establishment.findFirstOrThrow();
    const res = await admin.post("/api/admin/managers").send({ email: "mixte@test.local", profileName: "M", phone: "", establishmentIds: [w.id] });
    expect(res.body.error).toBe("EMAIL_TAKEN");
  });
});
