import type { Prisma, PrismaClient } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { prisma } from "../src/infra/db.js";
import { fromPrices, honestFromPrice } from "../src/shared/catalogPricing.js";
import { lockLodging } from "../src/shared/lodgingLock.js";
import { makeSetupToken } from "../src/shared/password.js";
import { createAdmin, createClient, createOwnerA, createOwnerB, seedVisibleEstablishment } from "./factories.js";
import { httpClient, loginCookieClient } from "./http.js";

const DAY = 86_400_000;
const day = (n: number) => new Date(Date.parse("2030-06-01T00:00:00Z") + n * DAY);
const ymd = (n: number) => day(n).toISOString().slice(0, 10);
const row = (id: string) => prisma.establishment.findUniqueOrThrow({ where: { id } });
const set = (id: string, data: Prisma.EstablishmentUpdateInput) => prisma.establishment.update({ where: { id }, data });

async function complete() {
  const w = await createOwnerA();
  const id = w.lodging.id;
  await set(id, { cancellationPolicy: "48 h", maxGuests: 3, petsAllowed: false, smokingAllowed: false, partiesAllowed: false });
  await prisma.siteSettings.update({ where: { establishmentId: id }, data: { checkInTime: "15:00", checkOutTime: "11:00" } });
  return { w, id, agent: await loginCookieClient(w.owner) };
}

describe("correctif 3 : vidage après publication", () => {
  it.each([
    ["cancellation", { cancellationPolicy: "  " }],
    ["capacity", { maxGuests: null }],
    ["houseRules", { petsAllowed: null }]
  ])("PATCH %s exige la même confirmation que la publication", async (field, body) => {
    const { id, agent } = await complete();
    const before = await row(id);
    const res = await agent.patch(`/api/admin/establishments/${id}`).send(body);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: "LISTING_FIELDS_EMPTY", fields: [field] });
    expect((await agent.patch(`/api/admin/establishments/${id}`).send({ ...body, acceptEmpty: ["times"] })).status).toBe(409);
    expect(await row(id)).toEqual(before);
    expect((await agent.patch(`/api/admin/establishments/${id}`).send({ ...body, acceptEmpty: [field] })).status).toBe(200);
    // Déjà vide : renvoyer le même formulaire ne redemande rien.
    expect((await agent.patch(`/api/admin/establishments/${id}`).send(body)).status).toBe(200);
  });

  it("PUT réglages : vider les horaires exige la confirmation", async () => {
    const { agent } = await complete();
    expect((await agent.put("/api/admin/settings").send({ checkInTime: "" })).body).toMatchObject({ error: "LISTING_FIELDS_EMPTY", fields: ["times"] });
    expect((await agent.put("/api/admin/settings").send({ checkInTime: "", acceptEmpty: ["times"] })).status).toBe(200);
  });

  it("un bien en attente de rétablissement automatique est protégé aussi ; un brouillon non", async () => {
    const { id, agent } = await complete();
    for (const data of [{ hiddenForUnpaid: true, unpaidRestoreStatus: "PUBLISHED" as const }, { hiddenForUnpaid: false, unpaidRestoreStatus: null, identityRestoreStatus: "PUBLISHED" as const }]) {
      await set(id, { publicationStatus: "HIDDEN", isVisible: false, ...data });
      expect((await agent.patch(`/api/admin/establishments/${id}`).send({ maxGuests: null })).status).toBe(409);
    }
    await set(id, { publicationStatus: "DRAFT", identityRestoreStatus: null });
    expect((await agent.patch(`/api/admin/establishments/${id}`).send({ maxGuests: null })).status).toBe(200);
  });

  it("un détour par la location au mois ne contourne pas la confirmation", async () => {
    const { id, agent } = await complete();
    await set(id, { publicationStatus: "HIDDEN", isVisible: false, identityRestoreStatus: "PUBLISHED" });
    const patch = (body: object) => agent.patch(`/api/admin/establishments/${id}`).send(body);
    // En attente de rétablissement, la nature est verrouillée comme sur un logement publié.
    const kind = await patch({ rentalKind: "UNFURNISHED_MONTHLY" });
    expect(kind.status).toBe(409);
    expect(kind.body.error).toBe("RENTAL_KIND_LOCKED");
    expect((await patch({ maxGuests: null })).body).toMatchObject({ error: "LISTING_FIELDS_EMPTY", fields: ["capacity"] });
    expect((await patch({ maxGuests: null, acceptEmpty: ["capacity"] })).status).toBe(200);
    expect(await row(id)).toMatchObject({ rentalKind: "FURNISHED_TOURISM", identityRestoreStatus: "PUBLISHED" });
  });
});

describe("correctif 3 : caution et frais lus", () => {
  async function offer() {
    const w = await createOwnerA();
    await set(w.lodging.id, { depositCents: 30000 });
    const c = await createClient();
    const tok = makeSetupToken();
    const b = await prisma.booking.create({ data: { establishmentId: w.lodging.id, userId: c.id, startDate: day(0), endDate: day(3), respondBy: new Date(Date.now() + DAY), proposedPriceCents: 25000, priceProposalStatus: "PENDING", priceDecisionTokenHash: tok.hash, ancillaryTotalCents: 4000 } });
    const agent = await loginCookieClient(c);
    const base = { priceCents: 25000, startDate: ymd(0), endDate: ymd(3) };
    const expected = { ...base, depositCents: 30000, ancillaryTotalCents: 4000 };
    const decide = (e: object, kind = "price", pub = false) =>
      pub ? httpClient().post(`/api/public/bookings/${b.id}/${kind}-decision`).send({ token: tok.token, accept: true, expected: e })
        : agent.post(`/api/bookings/${b.id}/${kind}-decision`).send({ accept: true, expected: e });
    return { w, b, tok, agent, base, expected, decide };
  }

  it("prix : caution ou frais absents ou modifiés refusés sur les deux routes ; la caution lue est figée", async () => {
    const o = await offer();
    expect((await o.agent.get("/api/bookings/me")).body[0]).toMatchObject({ depositCents: 30000 });
    for (const pub of [false, true]) {
      expect((await o.decide(o.base, "price", pub)).body.error).toBe("EXPECTED_REQUIRED");
      expect((await o.decide({ ...o.expected, ancillaryTotalCents: 0 }, "price", pub)).body.error).toBe("PROPOSAL_CHANGED");
    }
    await set(o.w.lodging.id, { depositCents: 90000 });
    for (const pub of [false, true]) expect((await o.decide(o.expected, "price", pub)).body.error).toBe("PROPOSAL_CHANGED");
    await set(o.w.lodging.id, { depositCents: 30000 });
    expect((await o.decide(o.expected)).status).toBe(200);
    await set(o.w.lodging.id, { depositCents: 90000 });
    const owner = await loginCookieClient(o.w.owner);
    expect((await owner.post(`/api/admin/bookings/${o.b.id}/status`).send({ status: "CONFIRMED" })).status).toBe(200);
    expect((await prisma.booking.findUniqueOrThrow({ where: { id: o.b.id } })).agreedDepositCents).toBe(30000);
  });

  it("prolongation : caution et frais exigés et comparés sur les deux routes", async () => {
    const o = await offer();
    await prisma.booking.update({ where: { id: o.b.id }, data: { status: "CONFIRMED", agreedPriceCents: 25000, agreedDepositCents: 20000, agreedTermsFrozenAt: new Date(), extensionStartDate: day(0), extensionEndDate: day(3), extensionPriceCents: 25000, extensionStatus: "PENDING", extensionTokenHash: o.tok.hash, extensionExpiresAt: new Date(Date.now() + DAY) } });
    expect((await httpClient().post(`/api/public/bookings/${o.b.id}/decision-details`).send({ token: o.tok.token, kind: "extension" })).body.depositCents).toBe(20000);
    expect((await o.agent.get("/api/bookings/me")).body[0].depositCents).toBe(20000);
    for (const pub of [false, true]) {
      expect((await o.decide(o.base, "extension", pub)).body.error).toBe("EXPECTED_REQUIRED");
      expect((await o.decide(o.expected, "extension", pub)).body.error).toBe("PROPOSAL_CHANGED");
      expect((await o.decide({ ...o.expected, depositCents: 20000, ancillaryTotalCents: 1 }, "extension", pub)).body.error).toBe("PROPOSAL_CHANGED");
    }
    expect((await o.decide({ ...o.expected, depositCents: 20000 }, "extension", true)).status).toBe(200);
  });
});

describe("correctif 3 : archivage", () => {
  async function setup() {
    const b = await createOwnerB();
    const w = await createOwnerA();
    const id = w.lodging.id;
    await set(id, { publicationStatus: "HIDDEN", isVisible: false });
    const admin = await loginCookieClient(await createAdmin());
    return { b, w, id, admin, archive: () => admin.post(`/api/admin/establishments/${id}/archive`), unarchive: () => admin.post(`/api/admin/establishments/${id}/unarchive`) };
  }

  it("l’archivage attend le verrou et voit la réservation concurrente", async () => {
    const s = await setup();
    const c = await createClient();
    let pending!: Promise<{ body: { error?: string } }>;
    await prisma.$transaction(async (tx) => {
      await lockLodging(tx, s.id);
      pending = s.archive().then((r) => r);
      await new Promise((r) => setTimeout(r, 400));
      await tx.booking.create({ data: { establishmentId: s.id, userId: c.id, startDate: day(0), endDate: day(2), status: "CONFIRMED" } });
    });
    expect((await pending).body.error).toBe("ACTIVE_BOOKINGS");
  });

  it("aucune réservation ne s’ajoute sur un logement archivé", async () => {
    const s = await setup();
    await s.archive();
    const owner = await loginCookieClient(s.w.owner);
    const res = await owner.post("/api/admin/bookings").send({ startDate: ymd(0), endDate: ymd(2), client: { firstName: "X", lastName: "Y", email: "x@test.local", phone: "0601020304" } });
    expect(res.body.error).toBe("ESTABLISHMENT_ARCHIVED");
  });

  it("le statut d’origine et le marqueur d’impayé survivent à l’aller-retour", async () => {
    const s = await setup();
    await set(s.id, { publicationStatus: "DRAFT" });
    await s.archive();
    await s.archive();
    expect((await s.admin.post(`/api/admin/establishments/${s.id}/withdraw`)).body.error).toBe("ESTABLISHMENT_ARCHIVED");
    await s.unarchive();
    expect((await row(s.id)).publicationStatus).toBe("DRAFT");

    await prisma.owner.update({ where: { id: s.w.ownerProfileId }, data: { identityVerifiedAt: new Date() } });
    await prisma.ownerSubscription.create({ data: { ownerId: s.w.ownerProfileId, year: 2028, status: "HIDDEN" } });
    await set(s.id, { publicationStatus: "HIDDEN", hiddenForUnpaid: true, unpaidRestoreStatus: "PUBLISHED" });
    await s.archive();
    expect(await row(s.id)).toMatchObject({ hiddenForUnpaid: true, unpaidRestoreStatus: "PUBLISHED" });
    await s.unarchive();
    expect(await row(s.id)).toMatchObject({ publicationStatus: "HIDDEN", hiddenForUnpaid: true, unpaidRestoreStatus: "PUBLISHED" });

    await s.archive();
    await s.admin.post(`/api/admin/owners/${s.w.ownerProfileId}/subscription/paid`).send({ year: 2028 });
    expect(await row(s.id)).toMatchObject({ publicationStatus: "HIDDEN", isVisible: false, hiddenForUnpaid: true });
    await s.unarchive();
    expect(await row(s.id)).toMatchObject({ publicationStatus: "PUBLISHED", isVisible: true, hiddenForUnpaid: false });
  });

  it("un logement archivé n’est jamais désigné remplaçant", async () => {
    const s = await setup();
    await set(s.b.lodging.id, { publicationStatus: "HIDDEN", isVisible: false, archivedAt: new Date() });
    expect((await s.admin.delete(`/api/admin/establishments/${s.id}`)).body.error).toBe("LAST_ESTABLISHMENT");
    const other = await prisma.establishment.create({ data: { name: "C", slug: "c" } });
    expect((await s.admin.delete(`/api/admin/establishments/${s.id}`)).status).toBe(200);
    expect((await row(other.id)).isDefault).toBe(true);
  });
});

describe("correctif 3 : prix du catalogue", () => {
  it("une ligne par logement sort de la base, avec le même résultat que le calcul de référence", async () => {
    const c = await createClient();
    const ids: string[] = [];
    for (let k = 0; k < 20; k++) {
      const e = await seedVisibleEstablishment(`L${k}`);
      ids.push(e.id);
      await prisma.siteSettings.update({ where: { establishmentId: e.id }, data: { minNights: k % 7 === 6 ? 10 : 1 } });
      const nights = Array.from({ length: k === 5 ? 5 : 400 }, (_, i) => ({
        establishmentId: e.id, date: day(i), priceCents: 5000 + ((i * 7919 + k * 31) % 4000),
        promoPercent: i % 9 === 0 ? 15 : null, promoLabel: null, arrivalAllowed: i % 11 !== 3, departureAllowed: i % 13 !== 5
      })).filter((_, i) => i % 97 !== 50);
      await prisma.dayConfig.createMany({ data: nights });
      if (k !== 5) {
        await prisma.calendarBlock.create({ data: { establishmentId: e.id, startDate: day(k * 3), endDate: day(k * 3 + 20) } });
        await prisma.booking.create({ data: { establishmentId: e.id, userId: c.id, startDate: day(100), endDate: day(130), status: "CONFIRMED" } });
        await prisma.booking.create({ data: { establishmentId: e.id, userId: c.id, startDate: day(140), endDate: day(400), status: "PENDING" } });
      }
    }
    let loaded = 0;
    const count = async (p: Promise<unknown>) => { const r = await p; loaded += Array.isArray(r) ? r.length : 0; return r; };
    const spy = new Proxy(prisma, {
      get(t, prop: string) {
        const v = (t as unknown as Record<string, unknown>)[prop];
        if (prop === "$queryRaw") return (...a: unknown[]) => count((v as (...x: unknown[]) => Promise<unknown>).apply(t, a));
        if (["dayConfig", "booking", "calendarBlock", "siteSettings"].includes(prop)) {
          return { findMany: (a: unknown) => count((v as { findMany: (a: unknown) => Promise<unknown> }).findMany(a)) };
        }
        return v;
      }
    }) as PrismaClient;
    const t0 = performance.now();
    const got = await fromPrices(spy, day(0));
    const sqlMs = performance.now() - t0;

    const t1 = performance.now();
    const [nights, bookings, blocks, settings] = await Promise.all([
      prisma.dayConfig.findMany({ where: { date: { gte: day(0) } } }),
      prisma.booking.findMany({ where: { status: "CONFIRMED" } }),
      prisma.calendarBlock.findMany(),
      prisma.siteSettings.findMany()
    ]);
    const ref = new Map(ids.map((id) => [id, honestFromPrice(nights.filter((n) => n.establishmentId === id), [...bookings, ...blocks].filter((b) => b.establishmentId === id), settings.find((s) => s.establishmentId === id)!.minNights)]));
    const refMs = performance.now() - t1;
    console.log(`[mesure fromPrices] ${nights.length} nuits : avant ${Math.round(refMs)} ms, après ${Math.round(sqlMs)} ms, ${loaded} lignes chargées`);
    for (const id of ids) expect(got.get(id)).toEqual(ref.get(id));
    expect(loaded).toBeLessThanOrEqual(ids.length);
  }, 60_000);
});
