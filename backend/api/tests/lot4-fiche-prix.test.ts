import { describe, expect, it, vi } from "vitest";
import { prisma } from "../src/infra/db.js";
import { makeSetupToken } from "../src/shared/password.js";
import { createAdmin, createClient, createManagerWithLodgings, createOwnerA, createOwnerB, seedVisibleEstablishment } from "./factories.js";
import { httpClient, loginCookieClient } from "./http.js";

const deleted = vi.hoisted(() => [] as string[]);
vi.mock("../src/infra/s3.js", () => ({
  createS3ObjectStorage: () => ({ deleteObject: async (key: string) => void deleted.push(key) })
}));

const day = (n: number, base = "2030-06-01") => new Date(Date.parse(`${base}T00:00:00Z`) + n * 86_400_000);
const ymd = (n: number) => day(n).toISOString().slice(0, 10);
const price = (establishmentId: string, prices: number[], from = 0) =>
  prisma.dayConfig.createMany({ data: prices.map((priceCents, i) => ({ establishmentId, date: day(from + i), priceCents })) });
const ALL = ["cancellation", "times", "houseRules", "capacity"];

async function draft() {
  const w = await createOwnerA();
  const id = w.lodging.id;
  await prisma.establishment.update({ where: { id }, data: { publicationStatus: "DRAFT", isVisible: false, description: "Studio", maxGuests: null as never } });
  await prisma.owner.update({ where: { id: w.ownerProfileId }, data: { identityVerifiedAt: new Date() } });
  await prisma.portfolioMedia.create({ data: { establishmentId: id, type: "image", s3Key: "k", isPublished: true } });
  await price(id, [8000]);
  const admin = await loginCookieClient(await createAdmin());
  const publish = (acceptEmpty?: string[]) => admin.post(`/api/admin/establishments/${id}/publish`).send(acceptEmpty ? { acceptEmpty } : {});
  return { w, id, admin, publish };
}

describe("lot4.1 publication sans vide silencieux", () => {
  it("R5/R10/L9/L8 : chaque champ vide doit être assumé explicitement", async () => {
    const { id, publish } = await draft();
    await prisma.establishment.update({ where: { id }, data: { cancellationPolicy: "   " } });
    const none = await publish();
    expect(none.status).toBe(409);
    expect(none.body.error).toBe("LISTING_FIELDS_EMPTY");
    for (const skipped of ALL) {
      expect((await publish(ALL.filter((f) => f !== skipped))).body.error).toBe("LISTING_FIELDS_EMPTY");
    }
    expect((await prisma.establishment.findUniqueOrThrow({ where: { id } })).publicationStatus).toBe("DRAFT");
    expect((await publish(ALL)).status).toBe(200);
  });

  it("R5/R10/L9/L8 : une fiche complète se publie directement, une règle partielle reste vide", async () => {
    const { id, publish } = await draft();
    await prisma.establishment.update({ where: { id }, data: { cancellationPolicy: "48 h", maxGuests: 3, petsAllowed: false, smokingAllowed: false } });
    await prisma.siteSettings.update({ where: { establishmentId: id }, data: { checkInTime: "15:00", checkOutTime: "11:00" } });
    expect((await publish()).body.error).toBe("LISTING_FIELDS_EMPTY");
    await prisma.establishment.update({ where: { id }, data: { partiesAllowed: false } });
    expect((await publish()).status).toBe(200);
  });

  it("L8 : aucune capacité inventée à la création ni à la demande", async () => {
    const w = await createOwnerA();
    const agent = await loginCookieClient(w.owner);
    const created = await agent.post("/api/admin/establishments").send({ name: "Neuf", rentalKind: "FURNISHED_TOURISM" });
    expect((await prisma.establishment.findUniqueOrThrow({ where: { id: created.body.id } })).maxGuests).toBeNull();
    expect((await agent.patch(`/api/admin/establishments/${w.lodging.id}`).send({ maxGuests: null })).status).toBe(200);
    const client = await loginCookieClient(await createClient());
    const b = await client.post("/api/bookings").send({ startDate: ymd(0), endDate: ymd(2), guestCount: 6 });
    expect(b.status).toBe(200);
    expect(b.body.guestCount).toBe(6);
    await agent.post(`/api/admin/establishments/${w.lodging.id}/activate`);
    expect((await agent.post(`/api/admin/bookings/${b.body.id}/status`).send({ status: "CONFIRMED" })).status).toBe(200);
  });
});

describe("lot4.2 prix honnêtes", () => {
  const card = async () => (await httpClient().get("/api/public/establishments")).body[0];

  it("T1 : le prix semaine est celui d’une vraie semaine consécutive et libre", async () => {
    const e = await seedVisibleEstablishment();
    await price(e.id, [1000, 9000]);
    expect((await card()).priceFrom).toEqual({ amountCents: 1000, period: "NIGHT" });
    await price(e.id, [5000, 8000, 8000, 8000, 8000, 8000, 8050], 10);
    expect((await card()).priceFrom).toEqual({ amountCents: 53050, period: "WEEK" });
    await prisma.calendarBlock.create({ data: { establishmentId: e.id, startDate: day(12), endDate: day(13) } });
    expect((await card()).priceFrom).toEqual({ amountCents: 1000, period: "NIGHT" });
  });

  it("T1 : une arrivée interdite ou une durée minimale supérieure à 7 nuits n’annonce pas de semaine", async () => {
    const e = await seedVisibleEstablishment();
    await price(e.id, Array(7).fill(7000));
    await prisma.dayConfig.updateMany({ where: { date: day(0) }, data: { arrivalAllowed: false } });
    expect((await card()).priceFrom.period).toBe("NIGHT");
    await prisma.dayConfig.updateMany({ data: { arrivalAllowed: true } });
    await prisma.siteSettings.updateMany({ data: { minNights: 14 } });
    expect((await card()).priceFrom.period).toBe("NIGHT");
  });

  it("T2 : l’aperçu de la demande détaille la caution hors total", async () => {
    const e = await seedVisibleEstablishment();
    await prisma.establishment.update({ where: { id: e.id }, data: { depositCents: 30000, depositReturnDays: 7 } });
    await price(e.id, [5050, 5050]);
    const res = await httpClient().post("/api/public/booking-pricing-preview").send({ startDate: ymd(0), endDate: ymd(2) });
    expect(res.body).toMatchObject({ depositCents: 30000, depositReturnDays: 7, grandTotalCents: 10100 });
  });
});

describe("lot4.3 recherche par dates", () => {
  const search = async (a = ymd(0), b = ymd(3)) => (await httpClient().get(`/api/public/establishments?arrival=${a}&departure=${b}`)).body[0];

  it("R6 : chaque motif de non-réservabilité est indiqué", async () => {
    const e = await seedVisibleEstablishment();
    expect((await search()).stay).toMatchObject({ bookable: false, reason: "NO_PRICE" });
    await price(e.id, [5000, 6000, 7000, 7000]);
    expect((await search()).stay).toMatchObject({ bookable: true, reason: null, totalCents: 18000 });
    const set = (data: object) => prisma.siteSettings.update({ where: { establishmentId: e.id }, data });
    await set({ minNights: 5 });
    expect((await search()).stay).toMatchObject({ bookable: false, reason: "MIN_NIGHTS" });
    await set({ minNights: 1, maintenanceMode: true });
    expect((await search()).stay.reason).toBe("MAINTENANCE_MODE");
    await set({ maintenanceMode: false });
    await prisma.dayConfig.updateMany({ where: { date: day(0) }, data: { arrivalAllowed: false } });
    expect((await search()).stay.reason).toBe("ARRIVAL_NOT_ALLOWED");
    await prisma.dayConfig.updateMany({ where: { date: day(0) }, data: { arrivalAllowed: true } });
    await prisma.dayConfig.updateMany({ where: { date: day(3) }, data: { departureAllowed: false } });
    expect((await search()).stay.reason).toBe("DEPARTURE_NOT_ALLOWED");
    expect((await search("2020-01-01", "2020-01-03")).stay.reason).toBe("PAST_DATES");
  });
});

describe("lot4.4 fiche", () => {
  it("L3 : les charges mensuelles ne sortent que pour un logement mensuel", async () => {
    const s = await seedVisibleEstablishment("Saisonnier");
    await prisma.establishment.update({ where: { id: s.id }, data: { monthlyChargesCents: 4321 } });
    const m = await seedVisibleEstablishment("Mensuel");
    await prisma.establishment.update({ where: { id: m.id }, data: { rentalKind: "UNFURNISHED_MONTHLY", monthlyRentCents: 60000, monthlyChargesCents: 5000 } });
    expect((await httpClient().get("/api/public/monthly-establishments")).body[0].monthlyChargesCents).toBe(5000);
    expect((await httpClient().get(`/api/public/establishments/by-slug/${m.slug}`)).body.monthlyChargesCents).toBe(5000);
    expect((await httpClient().get("/api/public/establishments")).text).not.toContain("4321");
    expect((await httpClient().get(`/api/public/establishments/by-slug/${s.slug}`)).text).not.toContain("4321");
  });
});

describe("lot4.5 décisions éclairées", () => {
  async function offer() {
    await createOwnerA();
    const b = await createOwnerB();
    await prisma.siteSettings.update({ where: { establishmentId: b.lodging.id }, data: { address: "1 rue Cachée" } });
    const c = await createClient("secret-client@test.local");
    const tok = makeSetupToken();
    const booking = await prisma.booking.create({
      data: {
        establishmentId: b.lodging.id, userId: c.id, startDate: day(0), endDate: day(3), notes: "note-privee",
        respondBy: new Date(Date.now() + 3_600_000), proposedPriceCents: 25000, priceProposalStatus: "PENDING",
        priceDecisionTokenHash: tok.hash, ancillaryTotalCents: 4000, ancillarySnapshot: [{ id: "f", label: "Ménage", priceCents: 4000 }]
      }
    });
    return { b, c, tok, booking };
  }
  const view = (id: string, token: string, kind = "price") => httpClient().post(`/api/public/bookings/${id}/decision-details`).send({ token, kind });

  it("T5 : le jeton montre logement, dates et montant sans rien d’autre", async () => {
    const { tok, booking } = await offer();
    const res = await view(booking.id, tok.token);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ lodgingName: "Logement B", startDate: ymd(0), endDate: ymd(3), proposedPriceCents: 25000, ancillaryTotalCents: 4000 });
    for (const secret of ["secret-client", "Cachée", "note-privee", tok.hash, "owner-b"]) expect(res.text).not.toContain(secret);
    expect((await view(booking.id, makeSetupToken().token)).status).toBe(403);
    expect((await view(booking.id, tok.token, "extension")).status).toBe(404);
    await prisma.booking.update({ where: { id: booking.id }, data: { respondBy: new Date(Date.now() - 1000) } });
    expect((await view(booking.id, tok.token)).body.error).toBe("BOOKING_EXPIRED");
  });

  it("T5 : une proposition remplacée entre lecture et acceptation est refusée", async () => {
    const { c, booking } = await offer();
    const agent = await loginCookieClient(c);
    const expected = { depositCents: null, ancillaryTotalCents: 4000, priceCents: 25000, startDate: ymd(0), endDate: ymd(3) };
    await prisma.booking.update({ where: { id: booking.id }, data: { proposedPriceCents: 99000 } });
    const res = await agent.post(`/api/bookings/${booking.id}/price-decision`).send({ accept: true, expected });
    expect(res.body.error).toBe("PROPOSAL_CHANGED");
    expect((await prisma.booking.findUniqueOrThrow({ where: { id: booking.id } })).priceProposalStatus).toBe("PENDING");
  });

  it("R9 : la prolongation est lisible par jeton et dans l’espace client, quel que soit le logement", async () => {
    const { c, tok, booking } = await offer();
    await prisma.booking.update({
      where: { id: booking.id },
      data: { status: "CONFIRMED", agreedPriceCents: 25000, extensionStartDate: day(0), extensionEndDate: day(5), extensionPriceCents: 12000, extensionStatus: "PENDING", extensionTokenHash: tok.hash, extensionExpiresAt: new Date(Date.now() + 3_600_000) }
    });
    expect((await view(booking.id, tok.token, "extension")).body).toMatchObject({
      lodgingName: "Logement B", endDate: ymd(3), extensionEndDate: ymd(5), extensionPriceCents: 12000, agreedPriceCents: 25000
    });
    const agent = await loginCookieClient(c);
    const mine = await agent.get("/api/bookings/me");
    expect(mine.body).toHaveLength(1);
    expect(mine.body[0]).toMatchObject({ lodgingName: "Logement B", extensionStatus: "PENDING" });
    expect(mine.text).not.toContain(tok.hash);
    const other = await loginCookieClient(await createClient("autre@test.local"));
    expect((await other.get("/api/bookings/me")).body).toHaveLength(0);
    expect((await other.post(`/api/bookings/${booking.id}/extension-decision`).send({ accept: true })).status).toBe(404);
    const stale = await agent.post(`/api/bookings/${booking.id}/extension-decision`).send({ accept: true, expected: { depositCents: null, ancillaryTotalCents: 4000, priceCents: 100, startDate: ymd(0), endDate: ymd(5) } });
    expect(stale.body.error).toBe("PROPOSAL_CHANGED");
  });
});

describe("lot4.6 suppression d’un logement", () => {
  async function setup() {
    await createOwnerB();
    const w = await createOwnerA();
    const id = w.lodging.id;
    await prisma.establishment.update({ where: { id }, data: { publicationStatus: "HIDDEN", isVisible: false } });
    return { w, id, admin: await loginCookieClient(await createAdmin()) };
  }

  it("P6 : des traces imposent l’archivage, même pour l’admin, et l’archivé ne revient pas en ligne", async () => {
    const { w, id, admin } = await setup();
    const c = await createClient();
    const conv = await prisma.conversation.create({ data: { clientId: c.id, establishmentId: id } });
    await prisma.message.create({ data: { conversationId: conv.id, senderId: c.id, body: "Bonjour" } });
    const owner = await loginCookieClient(w.owner);
    expect((await owner.delete(`/api/admin/establishments/${id}`)).body.error).toBe("ADMIN_DELETE_REQUIRED");
    expect((await admin.delete(`/api/admin/establishments/${id}`)).body.error).toBe("ARCHIVE_REQUIRED");
    const manager = await loginCookieClient(await createManagerWithLodgings({ email: "m@test.local", lodgingIds: [id] }));
    for (const who of [owner, manager]) expect((await who.post(`/api/admin/establishments/${id}/archive`)).status).toBe(403);
    expect((await admin.post(`/api/admin/establishments/${id}/archive`)).status).toBe(200);
    expect(await prisma.message.count()).toBe(1);
    expect((await owner.post(`/api/admin/establishments/${id}/publication-request`)).body.error).toBe("ESTABLISHMENT_ARCHIVED");
    expect((await admin.post(`/api/admin/establishments/${id}/publish`).send({ acceptEmpty: ALL })).body.error).toBe("ESTABLISHMENT_ARCHIVED");
    expect((await admin.patch(`/api/admin/establishments/${id}`).send({ isVisible: true })).body.error).toBe("ESTABLISHMENT_ARCHIVED");
    await prisma.establishment.update({ where: { id }, data: { publicationStatus: "PUBLISHED", isVisible: true } });
    expect((await httpClient().get("/api/public/establishments")).body.map((r: { id: string }) => r.id)).not.toContain(id);
    expect((await admin.post(`/api/admin/establishments/${id}/unarchive`)).status).toBe(200);
    expect(await prisma.establishment.findUniqueOrThrow({ where: { id } })).toMatchObject({ publicationStatus: "HIDDEN", isVisible: false });
  });

  it("P6 : un logement publié, réservé ou loué ne s’efface pas", async () => {
    const { id, admin } = await setup();
    await prisma.establishment.update({ where: { id }, data: { publicationStatus: "PUBLISHED", isVisible: true } });
    expect((await admin.delete(`/api/admin/establishments/${id}`)).body.error).toBe("WITHDRAWAL_REQUIRED");
    await prisma.establishment.update({ where: { id }, data: { publicationStatus: "HIDDEN", isVisible: false } });
    const c = await createClient();
    const b = await prisma.booking.create({ data: { establishmentId: id, userId: c.id, startDate: day(0), endDate: day(2), status: "CONFIRMED" } });
    expect((await admin.delete(`/api/admin/establishments/${id}`)).body.error).toBe("ARCHIVE_REQUIRED");
    expect((await admin.post(`/api/admin/establishments/${id}/archive`)).body.error).toBe("ACTIVE_BOOKINGS");
    await prisma.booking.delete({ where: { id: b.id } });
    await prisma.monthlyTenant.create({ data: { establishmentId: id, name: "T" } });
    expect((await admin.delete(`/api/admin/establishments/${id}`)).body.error).toBe("ARCHIVE_REQUIRED");
  });

  it("un logement sans trace est supprimé avec ses objets stockés", async () => {
    const { id, admin } = await setup();
    deleted.length = 0;
    await prisma.portfolioMedia.create({ data: { establishmentId: id, type: "image", s3Key: "a.jpg", thumbS3Key: "t.jpg" } });
    expect((await admin.delete(`/api/admin/establishments/${id}`)).status).toBe(200);
    expect(deleted.sort()).toEqual(["a.jpg", "t.jpg"]);
  });
});
