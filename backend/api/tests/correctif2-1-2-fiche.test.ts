import { describe, expect, it } from "vitest";
import { prisma } from "../src/infra/db.js";
import * as jobs from "../src/modules/compliance/complianceJobs.js";
import { MailService } from "../src/modules/mail/mail.service.js";
import { PrismaSettingsRepository } from "../src/modules/settings/settings.repository.js";
import { makeSetupToken } from "../src/shared/password.js";
import { createAdmin, createClient, createOwnerA } from "./factories.js";
import { httpClient, loginCookieClient } from "./http.js";
import { createTestMailSender } from "./testMail.js";

const DAY = 86_400_000;
const today = Math.floor(Date.now() / DAY) * DAY;
const day = (n: number) => new Date(today + n * DAY);
const ymd = (n: number) => day(n).toISOString().slice(0, 10);
const row = (id: string) => prisma.establishment.findUniqueOrThrow({ where: { id } });
const mail = () => new MailService(createTestMailSender(), new PrismaSettingsRepository(prisma));

describe("1 : archivage incontournable", () => {
  async function setup() {
    const w = await createOwnerA();
    const id = w.lodging.id;
    const c = await createClient();
    const b = await prisma.booking.create({ data: { establishmentId: id, userId: c.id, startDate: day(-10), endDate: day(-7), status: "CONFIRMED", agreedPriceCents: 30000, agreedTermsFrozenAt: new Date() } });
    const admin = await loginCookieClient(await createAdmin());
    await prisma.user.update({ where: { email: (await admin.get("/api/me")).body.email }, data: { activeEstablishmentId: id } });
    const owner = await loginCookieClient(w.owner);
    return {
      id, b, c, admin, owner,
      archive: () => admin.post(`/api/admin/establishments/${id}/archive`),
      booking: () => prisma.booking.findUniqueOrThrow({ where: { id: b.id } })
    };
  }

  it("prolongation en attente, archivage, acceptation : aucun séjour futur sur le logement archivé", async () => {
    const s = await setup();
    const proposed = await s.owner.patch(`/api/admin/bookings/${s.b.id}`).send({ startDate: ymd(-10), endDate: ymd(5), extensionPriceCents: 5000 });
    expect(proposed.body.extensionProposalStatus).toBe("PENDING");
    const tok = makeSetupToken();
    await prisma.booking.update({ where: { id: s.b.id }, data: { extensionTokenHash: tok.hash } });
    expect((await s.archive()).status).toBe(200);
    const expected = { priceCents: 5000, startDate: ymd(-10), endDate: ymd(5), depositCents: null, ancillaryTotalCents: 0 };
    const client = await loginCookieClient(s.c);
    const one = await client.post(`/api/bookings/${s.b.id}/extension-decision`).send({ accept: true, expected });
    const two = await httpClient().post(`/api/public/bookings/${s.b.id}/extension-decision`).send({ token: tok.token, accept: true, expected });
    expect([one.body.error, two.body.error]).toEqual(["ESTABLISHMENT_ARCHIVED", "ESTABLISHMENT_ARCHIVED"]);
    expect(await s.booking()).toMatchObject({ endDate: day(-7), agreedPriceCents: 30000 });
    // Le refus reste possible.
    expect((await client.post(`/api/bookings/${s.b.id}/extension-decision`).send({ accept: false, expected })).status).toBe(200);
  });

  it("déplacement ou prolongation d’un séjour passé vers le futur refusé sur logement archivé", async () => {
    const s = await setup();
    expect((await s.archive()).status).toBe(200);
    for (const agent of [s.owner, s.admin]) {
      const moved = await agent.patch(`/api/admin/bookings/${s.b.id}`).send({ startDate: ymd(10), endDate: ymd(13) });
      expect(moved.body.error).toBe("ESTABLISHMENT_ARCHIVED");
      const longer = await agent.patch(`/api/admin/bookings/${s.b.id}`).send({ startDate: ymd(-10), endDate: ymd(5), extensionPriceCents: 100 });
      expect(longer.body.error).toBe("ESTABLISHMENT_ARCHIVED");
    }
    expect(await s.booking()).toMatchObject({ startDate: day(-10), endDate: day(-7), extensionStatus: "NONE" });
    // Une note sur un séjour passé reste modifiable.
    expect((await s.owner.patch(`/api/admin/bookings/${s.b.id}`).send({ startDate: ymd(-10), endDate: ymd(-7), notes: "vu" })).status).toBe(200);
  });
});

describe("2 : état de rétablissement préservé", () => {
  const original = { publicationStatus: "PENDING_WITHDRAWAL" as const, isVisible: false };
  async function setup() {
    const w = await createOwnerA();
    const id = w.lodging.id;
    await prisma.establishment.update({ where: { id }, data: original });
    return { id, ownerId: w.ownerProfileId, owner: await loginCookieClient(w.owner), admin: await loginCookieClient(await createAdmin()) };
  }
  async function refused(s: Awaited<ReturnType<typeof setup>>) {
    const before = await row(s.id);
    expect(before.publicationStatus).toBe("HIDDEN");
    const results = [
      await s.owner.post(`/api/admin/establishments/${s.id}/publication-request`),
      await s.admin.post(`/api/admin/establishments/${s.id}/withdraw`)
    ];
    expect(await row(s.id)).toEqual(before);
    for (const r of results) {
      expect(r.status).toBe(409);
      expect(r.body.error).toBe("RESTORE_PENDING");
      expect(r.body.message).toMatch(/automatiquement/);
    }
  }

  it("impayé : demande de publication et retrait refusés, le paiement rend l’état d’origine", async () => {
    const s = await setup();
    await prisma.owner.update({ where: { id: s.ownerId }, data: { identityVerifiedAt: new Date() } });
    await prisma.ownerSubscription.create({ data: { ownerId: s.ownerId, year: 2028, status: "HIDDEN" } });
    await prisma.establishment.update({ where: { id: s.id }, data: { calendarUpdatedAt: new Date("2028-03-01") } });
    await jobs.runComplianceJobs(mail(), new Date("2028-03-01T10:00:00Z"));
    await refused(s);
    expect((await s.admin.post(`/api/admin/owners/${s.ownerId}/subscription/paid`).send({ year: 2028 })).status).toBe(200);
    expect(await row(s.id)).toMatchObject(original);
    expect((await s.admin.post(`/api/admin/establishments/${s.id}/withdraw`)).status).toBe(200);
  });

  it("identité : même séquence, la vérification rend l’état d’origine", async () => {
    const s = await setup();
    await jobs.enforceVerifiedOwners(mail());
    await refused(s);
    expect((await s.admin.post(`/api/admin/directory/owners/${s.ownerId}/verify-identity`)).status).toBe(200);
    expect(await row(s.id)).toMatchObject(original);
  });
});
