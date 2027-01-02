import { readdirSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { Server } from "socket.io";
import { io as ioc, type Socket } from "socket.io-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { createCompositionRoot } from "../src/compositionRoot.js";
import { prisma } from "../src/infra/db.js";
import type { MailSender, SendMailInput } from "../src/infra/mail.js";
import { signAuthToken } from "../src/middleware/auth.js";
import * as jobs from "../src/modules/compliance/complianceJobs.js";
import { MailService } from "../src/modules/mail/mail.service.js";
import { PrismaSettingsRepository } from "../src/modules/settings/settings.repository.js";
import { makeSetupToken } from "../src/shared/password.js";
import { createAdmin, createClient, createGuest, createManagerWithLodgings, createOwnerA, createOwnerB, seedVisibleEstablishment, TEST_PASSWORD, type TestUser } from "./factories.js";
import { httpClient, loginCookieClient, TEST_APP_ORIGIN } from "./http.js";

vi.mock("../src/infra/s3.js", () => ({
  createS3ObjectStorage: () => ({ deleteObject: async () => { throw new Error("s3 indisponible"); } })
}));

const H = 3_600_000;
const ADMIN_MAIL = "admin-test@example.test";
const enforce = (mail: MailService) => jobs.enforceVerifiedOwners(mail);
const row = (id: string) => prisma.establishment.findUniqueOrThrow({ where: { id } });
const verify = (id: string) => prisma.owner.update({ where: { id }, data: { identityVerifiedAt: new Date() } });
const until = async (fn: () => Promise<boolean> | boolean) => {
  for (let i = 0; i < 60; i++) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error("timeout");
};
function mailer() {
  const state = { down: false, sent: [] as SendMailInput[] };
  const sender: MailSender = { enabled: true, async send(m) { if (state.down) throw new Error("down"); state.sent.push(m); } };
  return { state, service: new MailService(sender, new PrismaSettingsRepository(prisma)) };
}
const quiet = () => { vi.spyOn(console, "error").mockImplementation(() => {}); vi.spyOn(console, "warn").mockImplementation(() => {}); };
afterEach(() => vi.restoreAllMocks());

describe("décisions du propriétaire", () => {
  it("2 : une ancienne capacité de 2 reste enregistrée et affichée, sans relance", async () => {
    const w = await createOwnerA();
    await verify(w.ownerProfileId);
    const { slug } = await prisma.establishment.update({ where: { id: w.lodging.id }, data: { maxGuests: 2 } });
    const { state, service } = mailer();
    await enforce(service);
    await jobs.runComplianceJobs(service);
    expect(state.sent).toHaveLength(0);
    expect((await row(w.lodging.id)).maxGuests).toBe(2);
    expect((await httpClient().get(`/api/public/establishments/by-slug/${slug}`)).body.maxGuests).toBe(2);
  });

  it("3 P1 : l’existant non vérifié est masqué, le propriétaire averti, l’admin le voit et la vérification rétablit", async () => {
    const a = await createOwnerA();
    const b = await createOwnerB();
    await prisma.establishment.update({ where: { id: b.lodging.id }, data: { publicationStatus: "PENDING_WITHDRAWAL" } });
    const draft = await prisma.establishment.create({ data: { name: "Brouillon", slug: "brouillon", publicationStatus: "DRAFT", isVisible: false } });
    const { state, service } = mailer();
    await enforce(service);
    await enforce(service);
    for (const w of [a, b]) expect(await row(w.lodging.id)).toMatchObject({ publicationStatus: "HIDDEN", isVisible: false });
    expect((await row(draft.id)).publicationStatus).toBe("DRAFT");
    expect((await httpClient().get("/api/public/establishments")).body).toHaveLength(0);
    await until(() => state.sent.length >= 2);
    expect(state.sent.map((m) => m.to[0]!.email).sort()).toEqual([a.owner.email, b.owner.email]);

    const owner = await loginCookieClient(a.owner);
    expect((await owner.get("/api/admin/unverified-listings")).status).toBe(403);
    expect((await owner.post(`/api/admin/directory/owners/${a.ownerProfileId}/verify-identity`)).status).toBe(403);
    expect((await owner.get("/api/admin/establishments")).text).toContain('"hiddenForIdentity":true');
    const admin = await loginCookieClient(await createAdmin());
    await admin.patch(`/api/admin/establishments/${a.lodging.id}`).send({ isVisible: true });
    expect((await httpClient().get("/api/public/establishments")).body).toHaveLength(0);
    const list = await admin.get("/api/admin/unverified-listings");
    expect(list.body.map((r: { id: string }) => r.id).sort()).toEqual([a.lodging.id, b.lodging.id].sort());

    await admin.post(`/api/admin/directory/owners/${a.ownerProfileId}/verify-identity`);
    await admin.post(`/api/admin/directory/owners/${b.ownerProfileId}/verify-identity`);
    expect(await row(a.lodging.id)).toMatchObject({ publicationStatus: "PUBLISHED", isVisible: true });
    expect((await row(b.lodging.id)).publicationStatus).toBe("PENDING_WITHDRAWAL");
    expect((await admin.get("/api/admin/unverified-listings")).body).toHaveLength(0);
  });

  it("3 P1 : un retrait est refusé pendant l’attente ; un masquage de modération n’est pas annulé par la vérification", async () => {
    const a = await createOwnerA();
    const b = await createOwnerB();
    await enforce(mailer().service);
    const admin = await loginCookieClient(await createAdmin());
    expect((await admin.post(`/api/admin/establishments/${a.lodging.id}/withdraw`)).status).toBe(409);
    const report = await prisma.listingReport.create({ data: { establishmentId: b.lodging.id, reason: "x", ownerContactedAt: new Date() } });
    expect((await admin.post(`/api/admin/listing-reports/${report.id}/hide`)).status).toBe(200);
    for (const w of [a, b]) await admin.post(`/api/admin/directory/owners/${w.ownerProfileId}/verify-identity`);
    expect((await admin.post(`/api/admin/establishments/${a.lodging.id}/withdraw`)).status).toBe(200);
    for (const w of [a, b]) expect((await row(w.lodging.id)).publicationStatus).toBe("HIDDEN");
  });

  it("4 P2 : sans e-mail, le compteur part de l’alerte admin confirmée puis masque après 3 échéances de 48 h", async () => {
    quiet();
    const w = await createOwnerA();
    await prisma.owner.update({ where: { id: w.ownerProfileId }, data: { email: null } });
    const t0 = Date.now();
    const at = (h: number) => new Date(t0 + h * H);
    await prisma.establishment.update({ where: { id: w.lodging.id }, data: { calendarUpdatedAt: at(-800), calendarReminderCount: 3, calendarReminderAt: at(-100) } });
    const { state, service } = mailer();
    state.down = true;
    await jobs.runComplianceJobs(service, at(0));
    expect((await row(w.lodging.id)).calendarReminderAt).toEqual(at(-100));
    state.down = false;
    await jobs.runComplianceJobs(service, at(10));
    await jobs.runComplianceJobs(service, at(11));
    expect(state.sent.map((m) => m.to[0]!.email)).toEqual([ADMIN_MAIL]);
    expect((await row(w.lodging.id)).calendarReminderCount).toBe(1);
    await jobs.runComplianceJobs(service, at(57));
    expect((await row(w.lodging.id)).calendarReminderCount).toBe(1);
    for (const [i, h] of [58, 106, 154].entries()) {
      await jobs.runComplianceJobs(service, at(h));
      expect(await row(w.lodging.id)).toMatchObject({ calendarReminderCount: i + 2, publicationStatus: "PUBLISHED" });
    }
    await jobs.runComplianceJobs(service, at(202));
    expect(await row(w.lodging.id)).toMatchObject({ publicationStatus: "HIDDEN", isVisible: false });
  });

  it("5 T5 : une demande sans tarif est acceptée puis chiffrée par le propriétaire", async () => {
    const w = await createOwnerA();
    const client = await loginCookieClient(await createClient());
    const b = await client.post("/api/bookings").send({ startDate: "2030-06-10", endDate: "2030-06-12" });
    expect(b.status).toBe(200);
    const owner = await loginCookieClient(w.owner);
    expect((await owner.post(`/api/admin/bookings/${b.body.id}/price-proposal`).send({ proposedPriceCents: 20000, message: "Voici" })).status).toBe(200);
    const ok = await client.post(`/api/bookings/${b.body.id}/price-decision`).send({ accept: true, expected: { depositCents: null, ancillaryTotalCents: 0, priceCents: 20000, startDate: "2030-06-10", endDate: "2030-06-12" } });
    expect(ok.status).toBe(200);
  });

  it("6 et 8 : caution et distance aux thermes sortent telles quelles", async () => {
    const e = await seedVisibleEstablishment();
    await prisma.establishment.update({ where: { id: e.id }, data: { depositCents: 45050, depositReturnDays: 10 } });
    await prisma.siteSettings.update({ where: { establishmentId: e.id }, data: { latitude: 43.43964, longitude: 3.67584 } });
    const detail = (await httpClient().get(`/api/public/establishments/by-slug/${e.slug}`)).body;
    expect(detail).toMatchObject({ depositCents: 45050, depositReturnDays: 10, distanceThermesKm: 0.3 });
  });

  it("7 : images_studio ne garde que les photos originales", () => {
    const files = readdirSync(fileURLToPath(new URL("../../../images_studio", import.meta.url)));
    expect(files.filter((f) => / - Copie|\.pdf$/i.test(f))).toEqual([]);
    expect(files.length).toBeGreaterThan(0);
  });

  it("9 : la déconnexion ferme toutes les sessions et coupe les sockets, un jeton périmé ne ferme rien", async () => {
    await seedVisibleEstablishment();
    const u = await createClient();
    const other = await createClient("autre@test.local");
    const cookie = (x: TestUser) => `sdg_token=${signAuthToken({ sub: x.id, role: x.role, email: x.email, sessionVersion: 0 })}`;
    const server = createServer();
    const io = new Server(server);
    server.on("request", createApp(createCompositionRoot(io).routers));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const call = (path: string, c: string, method = "GET") => fetch(url + path, { method, headers: { Cookie: c, Origin: TEST_APP_ORIGIN } });
    const sockets: Socket[] = [];
    try {
      const [a, b, o] = [cookie(u), cookie(u), cookie(other)];
      const s = ioc(url, { transports: ["websocket"], extraHeaders: { Cookie: b }, reconnection: false });
      sockets.push(s);
      await new Promise((r) => s.on("connect", () => r(null)));
      const cut = new Promise((r) => s.on("disconnect", r));
      expect((await call("/api/auth/logout", a, "POST")).status).toBe(200);
      await cut;
      expect((await call("/api/me", b)).status).toBe(401);
      expect((await call("/api/me", o)).status).toBe(200);
      const fresh = await loginCookieClient(u);
      await call("/api/auth/logout", a, "POST");
      expect((await fresh.get("/api/me")).status).toBe(200);
    } finally {
      sockets.forEach((s) => s.close());
      io.close();
      server.closeAllConnections();
    }
  });
});

describe("restes du rapport", () => {
  it("E2 : l’e-mail est en file avant le premier envoi et repris après un arrêt brutal", async () => {
    const seen: number[] = [];
    const hung = new MailService({ enabled: true, send: async () => { seen.push(await prisma.mailOutbox.count()); await new Promise(() => {}); } }, new PrismaSettingsRepository(prisma));
    hung.notifyNotice({ to: "g@test.local", subject: "S", text: "T" });
    await until(() => seen.length === 1);
    expect(seen).toEqual([1]);
    const { state, service } = mailer();
    await service.retryOutbox();
    expect(state.sent).toHaveLength(0);
    await service.retryOutbox(new Date(Date.now() + H));
    expect(state.sent).toHaveLength(1);
    service.notifyNotice({ to: "g@test.local", subject: "S2", text: "T" });
    await until(async () => state.sent.length === 2 && (await prisma.mailOutbox.count()) === 0);
  });

  async function guest(email: string) {
    const g = await createGuest(email);
    const tok = makeSetupToken();
    await prisma.user.update({ where: { id: g.id }, data: { profileName: "Tiers X", firstName: "Tiers", lastName: "X", phone: "0600000000", residenceAddress: "ailleurs", passwordSetupTokenHash: tok.hash, passwordSetupExpires: new Date(Date.now() + H) } });
    return { id: g.id, token: tok.token };
  }

  it("invité précréé : coordonnées purgées sauf confirmation du titulaire, sur les deux parcours", async () => {
    await seedVisibleEstablishment();
    const g = await guest("g1@test.local");
    const info = await httpClient().post("/api/auth/setup-password/details").send({ token: g.token });
    expect(info.body).toEqual({ residenceAddress: "ailleurs", confirmProfile: true, profileName: "Tiers X", phone: "0600000000" });
    expect((await httpClient().post("/api/auth/setup-password/details").send({ token: makeSetupToken().token })).status).toBe(400);
    expect((await httpClient().post("/api/auth/setup-password").send({ token: g.token, password: TEST_PASSWORD })).status).toBe(200);
    expect(await prisma.user.findUniqueOrThrow({ where: { id: g.id } })).toMatchObject({ profileName: null, firstName: null, lastName: null, phone: null, residenceAddress: null });

    const k = await guest("g2@test.local");
    await httpClient().post("/api/auth/setup-password").send({ token: k.token, password: TEST_PASSWORD, profileName: "Tiers X", phone: "0611111111" });
    expect(await prisma.user.findUniqueOrThrow({ where: { id: k.id } })).toMatchObject({ profileName: "Tiers X", firstName: "Tiers", phone: "0611111111" });

    const c = await createClient("actif@test.local");
    const tok = makeSetupToken();
    await prisma.user.update({ where: { id: c.id }, data: { passwordSetupTokenHash: tok.hash, passwordSetupExpires: new Date(Date.now() + H) } });
    expect((await httpClient().post("/api/auth/setup-password/details").send({ token: tok.token })).body).toEqual({ confirmProfile: false });
    await httpClient().post("/api/auth/setup-password").send({ token: tok.token, password: TEST_PASSWORD, profileName: "Autre" });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: c.id } })).profileName).toBe("Client Test");
  });

  it("D3 : un compte hors périmètre donne la même invitation qu’un compte inconnu, sans oracle", async () => {
    const w = await createOwnerA();
    const c = await createClient("connu@test.local");
    const admin = await createAdmin();
    const agent = await loginCookieClient(w.owner);
    const send = (email: string) => agent.post("/api/admin/bookings").send({ startDate: "2030-06-10", endDate: "2030-06-12", client: { firstName: "X", lastName: "Y", email, phone: "0601020304" } });
    const one = await send(c.email);
    const two = await send(admin.email);
    expect(one.status).toBe(201);
    expect(one.body.invitation.status).toBe("PENDING_ACCEPTANCE");
    expect({ ...two.body, invitation: { ...two.body.invitation, id: "x", expiresAt: "x" } })
      .toEqual({ ...one.body, invitation: { ...one.body.invitation, id: "x", expiresAt: "x" } });
    expect(await prisma.booking.count({ where: { userId: c.id } })).toBe(0);
  });

  it("T5/R9 : les valeurs lues sont obligatoires sur les quatre routes de décision", async () => {
    const w = await createOwnerA();
    const c = await createClient();
    const tok = makeSetupToken();
    const b = await prisma.booking.create({ data: { establishmentId: w.lodging.id, userId: c.id, startDate: new Date("2030-06-10"), endDate: new Date("2030-06-12"), respondBy: new Date(Date.now() + H), proposedPriceCents: 100, priceProposalStatus: "PENDING", priceDecisionTokenHash: tok.hash } });
    const agent = await loginCookieClient(c);
    for (const accept of [true, false]) {
      expect((await agent.post(`/api/bookings/${b.id}/price-decision`).send({ accept })).body.error).toBe("EXPECTED_REQUIRED");
      expect((await httpClient().post(`/api/public/bookings/${b.id}/price-decision`).send({ token: tok.token, accept })).body.error).toBe("EXPECTED_REQUIRED");
    }
    await prisma.booking.update({ where: { id: b.id }, data: { status: "CONFIRMED", extensionStatus: "PENDING", extensionStartDate: new Date("2030-06-10"), extensionEndDate: new Date("2030-06-14"), extensionPriceCents: 100, extensionTokenHash: tok.hash, extensionExpiresAt: new Date(Date.now() + H) } });
    expect((await agent.post(`/api/bookings/${b.id}/extension-decision`).send({ accept: true })).body.error).toBe("EXPECTED_REQUIRED");
    expect((await httpClient().post(`/api/public/bookings/${b.id}/extension-decision`).send({ token: tok.token, accept: true })).body.error).toBe("EXPECTED_REQUIRED");
  });

  it("stockage : un échec de nettoyage est conservé et visible de l’admin seul", async () => {
    quiet();
    const b = await createOwnerB();
    const w = await createOwnerA();
    await prisma.establishment.update({ where: { id: w.lodging.id }, data: { publicationStatus: "HIDDEN", isVisible: false } });
    await prisma.portfolioMedia.create({ data: { establishmentId: w.lodging.id, type: "image", s3Key: "orphelin.jpg" } });
    const admin = await loginCookieClient(await createAdmin());
    expect((await admin.delete(`/api/admin/establishments/${w.lodging.id}`)).status).toBe(200);
    expect((await admin.get("/api/admin/storage-failures")).body).toMatchObject([{ key: "orphelin.jpg", lastError: "s3 indisponible" }]);
    expect((await (await loginCookieClient(b.owner)).get("/api/admin/storage-failures")).status).toBe(403);
  });

  it("calendrier : les réservations de la fenêtre visible restent accessibles au-delà de la première page", async () => {
    const w = await createOwnerA();
    const c = await createClient();
    await prisma.booking.create({ data: { establishmentId: w.lodging.id, userId: c.id, startDate: new Date("2030-06-10"), endDate: new Date("2030-06-12"), status: "CONFIRMED" } });
    await prisma.booking.create({ data: { establishmentId: w.lodging.id, userId: c.id, startDate: new Date("2030-09-10"), endDate: new Date("2030-09-12"), status: "CONFIRMED" } });
    const agent = await loginCookieClient(w.owner);
    expect((await agent.get("/api/admin/bookings?from=2030-06-01T00:00:00.000Z&to=2030-07-01T00:00:00.000Z")).body).toHaveLength(1);
    expect((await agent.get("/api/admin/bookings?from=2000-01-01&to=2040-01-01")).status).toBe(400);
  });

  it("annuaire paginé : le masquage gestionnaire tient compte des propriétaires et locataires hors page", async () => {
    const w = await createOwnerA();
    const hidden = await createClient("aaa@test.local");
    const byPhone = await createClient("aab@test.local");
    await prisma.user.update({ where: { id: byPhone.id }, data: { phone: "0699" } });
    const shown = [await createClient("b1@test.local"), await createClient("b2@test.local")];
    for (const u of [hidden, byPhone, ...shown]) await prisma.conversation.create({ data: { clientId: u.id, establishmentId: w.lodging.id } });
    await prisma.monthlyTenant.create({ data: { establishmentId: w.lodging.id, name: "A", lastName: "A" } });
    await prisma.monthlyTenant.create({ data: { establishmentId: w.lodging.id, name: "Z", lastName: "Z", email: " AAA@test.local " } });
    const co = await prisma.owner.create({ data: { firstName: "Z", lastName: "ZZZ", phone: " 0699 " } });
    await prisma.establishmentOwner.create({ data: { establishmentId: w.lodging.id, ownerId: co.id } });
    const m = await loginCookieClient(await createManagerWithLodgings({ email: "zz@test.local", lodgingIds: [w.lodging.id] }));
    const emails: string[] = [];
    for (let offset = 0; offset < 4; offset++) {
      const page = (await m.get(`/api/admin/directory?limit=1&offset=${offset}`)).body;
      expect(page.tenants).toHaveLength(0);
      emails.push(...page.users.map((u: { email: string }) => u.email));
    }
    expect(emails).toEqual(["b1@test.local", "b2@test.local", "zz@test.local"]);
  });
});
