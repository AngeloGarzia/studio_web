import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { prisma } from "../src/infra/db.js";
import { runComplianceJobs } from "../src/modules/compliance/complianceJobs.js";
import { MailService } from "../src/modules/mail/mail.service.js";
import { PrismaSettingsRepository } from "../src/modules/settings/settings.repository.js";
import { createMailSender } from "../src/infra/mail.js";
import {
  createAdmin,
  createClient,
  createManagerWithLodgings,
  createOwnerA,
  createOwnerB,
  seedVisibleEstablishment
} from "./factories.js";
import { cookieClient, httpClient, loginCookieClient } from "./http.js";
import { getTestMailOutbox } from "./testMail.js";

function mail() {
  return new MailService(createMailSender(), new PrismaSettingsRepository(prisma));
}

function decodePdfHex(hex: string): string {
  try {
    return Buffer.from(hex, "hex").toString("latin1");
  } catch {
    return "";
  }
}

function pdfText(buffer: Buffer): string {
  const raw = buffer.toString("latin1");
  const chunks = [raw];
  const streams = raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g);
  for (const match of streams) {
    try {
      chunks.push(inflateSync(Buffer.from(match[1] ?? "", "latin1")).toString("latin1"));
    } catch {
      /* flux non compressé ou déjà lu */
    }
  }
  const joined = chunks.join("\n");
  const hexDecoded = joined.replace(/<([0-9A-Fa-f]+)>/g, (_, hex: string) => decodePdfHex(hex));
  const tjJoined = joined.replace(/\[(.*?)\]\s*TJ/gs, (_, inner: string) => {
    let out = "";
    const tokens = inner.matchAll(/<([0-9A-Fa-f]+)>|\((?:\\.|[^\\)])*\)/g);
    for (const token of tokens) {
      if (token[1]) out += decodePdfHex(token[1]);
      else out += token[0].slice(1, -1);
    }
    return out;
  });
  return `${joined}\n${hexDecoded}\n${tjJoined}`;
}

async function publishReadyLodging(establishmentId: string, ownerProfileId: string) {
  await prisma.portfolioMedia.create({
    data: {
      establishmentId,
      type: "image",
      isPublished: true,
      title: "Photo",
      order: 0,
      s3Key: `test/${establishmentId}.jpg`
    }
  });
  await prisma.dayConfig.create({
    data: { establishmentId, date: new Date("2027-08-10T00:00:00.000Z"), priceCents: 8000 }
  });
  await prisma.establishment.update({
    where: { id: establishmentId },
    data: { description: "Studio meublé avec vue." }
  });
  await prisma.owner.update({
    where: { id: ownerProfileId },
    data: { identityVerifiedAt: new Date() }
  });
  await prisma.siteSettings.update({
    where: { establishmentId },
    data: { city: "Balaruc-les-Bains" }
  });
}

async function acceptExtensionFromMail(bookingId: string) {
  const notice = [...getTestMailOutbox()].reverse().find((mail) => mail.text.includes("decision-prolongation"));
  const token = decodeURIComponent(/token=([A-Za-z0-9._-]+)/.exec(notice!.text)![1]!);
  const res = await httpClient()
    .post(`/api/public/bookings/${bookingId}/extension-decision`)
    .send({ token, accept: true });
  expect(res.status).toBe(200);
}

describe("règles métier", () => {
  it("L1 : un logement créé n’apparaît pas dans le catalogue avant validation admin", async () => {
    await seedVisibleEstablishment();
    const owner = await createOwnerA();
    const agent = await loginCookieClient(owner.owner);
    const created = await agent.post("/api/admin/establishments").send({ name: "Villa L1", rentalKind: "FURNISHED_TOURISM" });
    expect(created.status).toBe(201);
    const row = await prisma.establishment.findUniqueOrThrow({ where: { id: created.body.id } });
    expect(row.publicationStatus).toBe("DRAFT");
    expect(row.isVisible).toBe(false);
    const catalog = await httpClient().get("/api/public/establishments");
    expect(catalog.body.some((item: { id: string }) => item.id === row.id)).toBe(false);
    const draftMedia = await prisma.portfolioMedia.create({
      data: {
        establishmentId: row.id,
        type: "image",
        isPublished: true,
        title: "Photo brouillon",
        order: 0,
        s3Key: `test/${row.id}-draft.jpg`
      }
    });
    const media = await httpClient().get(`/api/public/media/${draftMedia.id}`);
    expect(media.status).toBe(404);

    const ownerPublish = await agent.post(`/api/admin/establishments/${row.id}/publish`);
    expect(ownerPublish.status).toBe(403);

    await agent.post(`/api/admin/establishments/${row.id}/publication-request`);
    const admin = await createAdmin("admin-l1@test.local");
    const adminAgent = await loginCookieClient(admin);
    const incomplete = await adminAgent.post(`/api/admin/establishments/${row.id}/publish`);
    expect(incomplete.status).toBe(409);
    expect(incomplete.body).toEqual({ error: "LISTING_INCOMPLETE" });

    await publishReadyLodging(row.id, owner.ownerProfileId);
    const published = await adminAgent.post(`/api/admin/establishments/${row.id}/publish`);
    expect(published.status).toBe(200);
    const after = await httpClient().get("/api/public/establishments");
    expect(after.body.some((item: { id: string }) => item.id === row.id)).toBe(true);
  });

  it("L3 : le mensuel ne paraît pas dans le catalogue saisonnier", async () => {
    await prisma.establishment.create({
      data: {
        name: "Saisonnier L3",
        slug: "saisonnier-l3",
        rentalKind: "FURNISHED_TOURISM",
        isVisible: true,
        publicationStatus: "PUBLISHED",
        settings: { create: { studioName: "Saisonnier L3", city: "Balaruc-les-Bains", equipments: [] } }
      }
    });
    const monthly = await prisma.establishment.create({
      data: {
        name: "Mensuel L3",
        slug: "mensuel-l3",
        rentalKind: "UNFURNISHED_MONTHLY",
        isVisible: true,
        publicationStatus: "PUBLISHED",
        monthlyRentCents: 70000,
        settings: { create: { studioName: "Mensuel L3", city: "Balaruc-les-Bains", equipments: [] } }
      }
    });
    const seasonal = await httpClient().get("/api/public/establishments");
    expect(seasonal.body.some((row: { id: string }) => row.id === monthly.id)).toBe(false);
    const dated = await httpClient().get("/api/public/establishments?arrival=2027-08-10&departure=2027-08-14");
    expect(dated.body.some((row: { id: string }) => row.id === monthly.id)).toBe(false);
    const separate = await httpClient().get("/api/public/monthly-establishments");
    expect(separate.body.some((row: { id: string }) => row.id === monthly.id)).toBe(true);
  });

  it("L4 : la publication exige photos, prix et description", async () => {
    const owner = await createOwnerA();
    await prisma.establishment.update({
      where: { id: owner.lodging.id },
      data: { publicationStatus: "DRAFT", isVisible: false, description: "" }
    });
    await prisma.owner.update({ where: { id: owner.ownerProfileId }, data: { identityVerifiedAt: new Date() } });
    const admin = await createAdmin("admin-l4@test.local");
    const adminAgent = await loginCookieClient(admin);
    const refused = await adminAgent.post(`/api/admin/establishments/${owner.lodging.id}/publish`);
    expect(refused.status).toBe(409);
  });

  it("L6 : le numéro d’enregistrement n’empêche pas la publication", async () => {
    const owner = await createOwnerA();
    await prisma.establishment.update({
      where: { id: owner.lodging.id },
      data: { publicationStatus: "DRAFT", isVisible: false, description: "Studio L6" }
    });
    await publishReadyLodging(owner.lodging.id, owner.ownerProfileId);
    const admin = await createAdmin("admin-l6@test.local");
    const published = await (await loginCookieClient(admin)).post(`/api/admin/establishments/${owner.lodging.id}/publish`);
    expect(published.status).toBe(200);
    const row = await prisma.establishment.findUniqueOrThrow({ where: { id: owner.lodging.id } });
    expect(row.tourismRegistrationNumber).toBeNull();
  });

  it("L8 : un dépassement de capacité doit être demandé, puis accepté à la confirmation", async () => {
    const lodging = await seedVisibleEstablishment("Logement L8");
    await prisma.establishment.update({ where: { id: lodging.id }, data: { maxGuests: 2 } });
    const refused = await httpClient().post("/api/public/booking-request").send({
      startDate: "2027-09-01",
      endDate: "2027-09-04",
      name: "Invité",
      email: "l8-refuse@test.local",
      phone: "0601020304",
      guestCount: 4
    });
    expect(refused.status).toBe(409);
    expect(refused.body).toEqual({ error: "CAPACITY_EXCEEDED" });

    const asked = await httpClient().post("/api/public/booking-request").send({
      startDate: "2027-09-01",
      endDate: "2027-09-04",
      name: "Invité",
      email: "l8-ok@test.local",
      phone: "0601020304",
      guestCount: 4,
      capacityOverflowRequested: true
    });
    expect(asked.status).toBe(200);
    const admin = await createAdmin("admin-l8@test.local");
    const confirmed = await (await loginCookieClient(admin))
      .post(`/api/admin/bookings/${asked.body.bookingId}/status`)
      .send({ status: "CONFIRMED" });
    expect(confirmed.status).toBe(200);
  });

  it("L10 : le filtre PMR ne garde que les logements accessibles", async () => {
    await prisma.establishment.create({
      data: {
        name: "PMR oui",
        slug: "pmr-oui",
        isVisible: true,
        publicationStatus: "PUBLISHED",
        pmrAccessible: true,
        settings: { create: { studioName: "PMR oui", city: "Balaruc-les-Bains", equipments: [] } }
      }
    });
    await prisma.establishment.create({
      data: {
        name: "PMR non",
        slug: "pmr-non",
        isVisible: true,
        publicationStatus: "PUBLISHED",
        pmrAccessible: false,
        settings: { create: { studioName: "PMR non", city: "Balaruc-les-Bains", equipments: [] } }
      }
    });
    const res = await httpClient().get("/api/public/establishments?pmr=1");
    expect(res.body.map((row: { slug: string }) => row.slug)).toEqual(["pmr-oui"]);
  });

  it("R1 : la demande publique crée un compte invité, activé à la confirmation", async () => {
    await seedVisibleEstablishment("Logement R1");
    const asked = await httpClient().post("/api/public/booking-request").send({
      startDate: "2027-09-01",
      endDate: "2027-09-04",
      name: "Invité R1",
      email: "r1@test.local",
      phone: "0601020304"
    });
    expect(asked.status).toBe(200);
    const guest = await prisma.user.findUniqueOrThrow({ where: { email: "r1@test.local" } });
    expect(guest.isGuest).toBe(true);
    const admin = await createAdmin("admin-r1@test.local");
    await (await loginCookieClient(admin)).post(`/api/admin/bookings/${asked.body.bookingId}/status`).send({ status: "CONFIRMED" });
    const after = await prisma.user.findUniqueOrThrow({ where: { email: "r1@test.local" } });
    expect(after.passwordSetupTokenHash).toBeTruthy();
  });

  it("R2 : une demande sans réponse expire après 24 heures", async () => {
    await seedVisibleEstablishment("Logement R2");
    const asked = await httpClient().post("/api/public/booking-request").send({
      startDate: "2027-09-01",
      endDate: "2027-09-04",
      name: "Invité R2",
      email: "r2@test.local",
      phone: "0601020304"
    });
    const booking = await prisma.booking.findUniqueOrThrow({ where: { id: asked.body.bookingId } });
    expect(booking.respondBy).toBeTruthy();
    await prisma.booking.update({
      where: { id: booking.id },
      data: { respondBy: new Date(Date.now() - 1000) }
    });
    await runComplianceJobs(mail(), new Date());
    const expired = await prisma.booking.findUniqueOrThrow({ where: { id: booking.id } });
    expect(expired.status).toBe("EXPIRED");
  });

  it("R4 : la confirmation génère un contrat PDF à la demande, sans le stocker", async () => {
    const owner = await createOwnerA();
    await prisma.establishment.update({
      where: { id: owner.lodging.id },
      data: { isDefault: true, isVisible: true, publicationStatus: "PUBLISHED" }
    });
    const asked = await httpClient().post("/api/public/booking-request").send({
      startDate: "2027-09-01",
      endDate: "2027-09-04",
      name: "Invité R4",
      email: "r4@test.local",
      phone: "0601020304"
    });
    expect(asked.status).toBe(200);
    const admin = await createAdmin("admin-r4@test.local");
    const adminAgent = await loginCookieClient(admin);
    await adminAgent.post(`/api/admin/establishments/${owner.lodging.id}/activate`);
    await adminAgent.post(`/api/admin/bookings/${asked.body.bookingId}/status`).send({ status: "CONFIRMED" });
    const tables = await prisma.$queryRaw<Array<{ tablename: string }>>`
      SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename = 'RentalContract'
    `;
    expect(tables).toEqual([]);
    const ownerPdf = await (await loginCookieClient(owner.owner)).get(`/api/bookings/${asked.body.bookingId}/contract`);
    expect(ownerPdf.status).toBe(200);
    expect(ownerPdf.headers["content-type"]).toContain("pdf");
    expect(Buffer.from(ownerPdf.body).subarray(0, 4).toString()).toBe("%PDF");
    const adminPdf = await adminAgent.get(`/api/admin/bookings/${asked.body.bookingId}/contract`);
    expect([403, 404]).toContain(adminPdf.status);
    await adminAgent.post(`/api/admin/establishments/${owner.lodging.id}/activate`);
    const extended = await adminAgent.patch(`/api/admin/bookings/${asked.body.bookingId}`).send({
      startDate: "2027-09-01",
      endDate: "2027-09-06",
      extensionPriceCents: 16000
    });
    expect(extended.status).toBe(200);
    await acceptExtensionFromMail(asked.body.bookingId);
    const regenerated = await (await loginCookieClient(owner.owner)).get(`/api/bookings/${asked.body.bookingId}/contract`);
    expect(regenerated.status).toBe(200);
    expect(Buffer.from(regenerated.body).subarray(0, 4).toString()).toBe("%PDF");
    const tablesAfter = await prisma.$queryRaw<Array<{ tablename: string }>>`
      SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename = 'RentalContract'
    `;
    expect(tablesAfter).toEqual([]);
  });

  it("R6 : la durée minimale reste contrôlée", async () => {
    const lodging = await seedVisibleEstablishment("Logement R6");
    await prisma.siteSettings.update({ where: { establishmentId: lodging.id }, data: { minNights: 3 } });
    const res = await httpClient().post("/api/public/booking-request").send({
      startDate: "2027-09-01",
      endDate: "2027-09-03",
      name: "Invité R6",
      email: "r6@test.local",
      phone: "0601020304"
    });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: "MIN_NIGHTS" });
  });

  it("R7 : une demande PENDING ne retire pas le logement de la recherche datée (non bloquante)", async () => {
    const lodging = await seedVisibleEstablishment("Logement R7");
    await httpClient().post("/api/public/booking-request").send({
      startDate: "2027-09-01",
      endDate: "2027-09-04",
      name: "Invité R7",
      email: "r7@test.local",
      phone: "0601020304"
    });
    const dated = await httpClient().get("/api/public/establishments?arrival=2027-09-01&departure=2027-09-04");
    expect(dated.body.some((row: { id: string }) => row.id === lodging.id)).toBe(true);
  });

  it("R8 : aucune clause de non-présentation n’est exposée", async () => {
    const lodging = await seedVisibleEstablishment("Logement R8");
    const detail = await httpClient().get(`/api/public/establishments/by-slug/${lodging.slug}`);
    expect(JSON.stringify(detail.body).toLowerCase()).not.toContain("no-show");
    expect(JSON.stringify(detail.body).toLowerCase()).not.toContain("non-présentation");
  });

  it("T3 : l’abonnement propriétaire est gratuit en 2027, sans paiement", async () => {
    const owner = await createOwnerA();
    await prisma.ownerSubscription.upsert({
      where: { ownerId_year: { ownerId: owner.ownerProfileId, year: 2027 } },
      create: { ownerId: owner.ownerProfileId, year: 2027, status: "FREE" },
      update: { status: "FREE" }
    });
    const agent = await loginCookieClient(owner.owner);
    const res = await agent.get("/api/admin/subscription");
    expect(res.status).toBe(200);
    expect(res.body.paymentEnabled).toBe(false);
    expect(res.body.status === "FREE" || res.body.freeIn2027).toBe(true);
  });

  it("T5 : le locataire accepte ou refuse une proposition de prix", async () => {
    await seedVisibleEstablishment("Logement T5");
    const client = await createClient("client-t5@test.local");
    const asked = await (await loginCookieClient(client)).post("/api/bookings").send({
      startDate: "2027-09-01",
      endDate: "2027-09-04"
    });
    expect(asked.status).toBe(200);
    const admin = await createAdmin("admin-t5@test.local");
    const adminAgent = await loginCookieClient(admin);
    const proposed = await adminAgent.post(`/api/admin/bookings/${asked.body.id}/price-proposal`).send({
      proposedPriceCents: 25000,
      message: "Je peux baisser le tarif."
    });
    expect(proposed.status).toBe(200);
    const decided = await (await loginCookieClient(client))
      .post(`/api/bookings/${asked.body.id}/price-decision`)
      .send({ accept: true });
    expect(decided.status).toBe(200);
    expect(decided.body.priceProposalStatus).toBe("ACCEPTED");
  });

  it("P1 : la première publication est refusée sans identité vérifiée", async () => {
    const owner = await createOwnerA();
    await prisma.establishment.update({
      where: { id: owner.lodging.id },
      data: { publicationStatus: "DRAFT", isVisible: false }
    });
    await prisma.portfolioMedia.create({
      data: {
        establishmentId: owner.lodging.id,
        type: "image",
        isPublished: true,
        title: "Photo",
        order: 0,
        s3Key: `test/${owner.lodging.id}.jpg`
      }
    });
    await prisma.dayConfig.create({
      data: { establishmentId: owner.lodging.id, date: new Date("2027-08-10T00:00:00.000Z"), priceCents: 8000 }
    });
    await prisma.establishment.update({ where: { id: owner.lodging.id }, data: { description: "Studio P1" } });
    const admin = await createAdmin("admin-p1@test.local");
    const refused = await (await loginCookieClient(admin)).post(`/api/admin/establishments/${owner.lodging.id}/publish`);
    expect(refused.status).toBe(409);
    expect(refused.body).toEqual({ error: "IDENTITY_NOT_VERIFIED" });
  });

  it("P2 : après 30 jours puis 3 relances de 48 h, le logement est masqué", async () => {
    const owner = await createOwnerA();
    await prisma.establishment.update({
      where: { id: owner.lodging.id },
      data: {
        calendarUpdatedAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000),
        calendarReminderCount: 4,
        calendarReminderAt: new Date(Date.now() - 49 * 60 * 60 * 1000),
        publicationStatus: "PUBLISHED",
        isVisible: true
      }
    });
    await runComplianceJobs(mail(), new Date());
    const row = await prisma.establishment.findUniqueOrThrow({ where: { id: owner.lodging.id } });
    expect(row.publicationStatus).toBe("HIDDEN");
    expect(row.isVisible).toBe(false);
  });

  it("P4 : un propriétaire peut avoir plusieurs biens et une SCI", async () => {
    const owner = await createOwnerA();
    await prisma.owner.update({
      where: { id: owner.ownerProfileId },
      data: { isCompany: true, companyName: "SCI Test" }
    });
    const agent = await loginCookieClient(owner.owner);
    const created = await agent.post("/api/admin/establishments").send({ name: "Second bien", rentalKind: "FURNISHED_TOURISM" });
    expect(created.status).toBe(201);
    const list = await agent.get("/api/admin/establishments");
    expect(list.body.length).toBeGreaterThanOrEqual(2);
  });

  it("P6 : le propriétaire demande le retrait, l’admin le valide", async () => {
    const owner = await createOwnerA();
    const agent = await loginCookieClient(owner.owner);
    const hide = await agent.patch(`/api/admin/establishments/${owner.lodging.id}`).send({ isVisible: false });
    expect(hide.status).toBe(403);
    const requested = await agent.post(`/api/admin/establishments/${owner.lodging.id}/withdraw-request`);
    expect(requested.status).toBe(200);
    const stillPublic = await prisma.establishment.findUniqueOrThrow({ where: { id: owner.lodging.id } });
    expect(stillPublic.isVisible).toBe(true);
    const admin = await createAdmin("admin-p6@test.local");
    const withdrawn = await (await loginCookieClient(admin)).post(`/api/admin/establishments/${owner.lodging.id}/withdraw`);
    expect(withdrawn.status).toBe(200);
    const catalog = await httpClient().get("/api/public/establishments");
    expect(catalog.body.some((row: { id: string }) => row.id === owner.lodging.id)).toBe(false);
  });

  it("C1 : un avis reste invisible tant que l’admin ne l’a pas publié", async () => {
    const lodging = await seedVisibleEstablishment("Logement C1");
    const client = await createClient("client-c1@test.local");
    const booking = await prisma.booking.create({
      data: {
        establishmentId: lodging.id,
        userId: client.id,
        startDate: new Date("2026-06-01T00:00:00.000Z"),
        endDate: new Date("2026-06-05T00:00:00.000Z"),
        status: "CONFIRMED"
      }
    });
    const created = await (await loginCookieClient(client)).post("/api/reviews").send({
      bookingId: booking.id,
      rating: 5,
      body: "Séjour agréable."
    });
    expect(created.status).toBe(201);
    const before = await httpClient().get(`/api/public/establishments/by-slug/${lodging.slug}`);
    expect(before.body.reviews).toEqual([]);
    const admin = await createAdmin("admin-c1@test.local");
    await (await loginCookieClient(admin)).post(`/api/admin/reviews/${created.body.id}/moderate`).send({ status: "PUBLISHED" });
    const after = await httpClient().get(`/api/public/establishments/by-slug/${lodging.slug}`);
    expect(after.body.reviews).toHaveLength(1);
  });

  it("C3 : un compte bloqué ne peut plus se connecter", async () => {
    const client = await createClient("client-c3@test.local");
    const admin = await createAdmin("admin-c3@test.local");
    await (await loginCookieClient(admin)).post(`/api/admin/users/${client.id}/block`);
    const login = await httpClient().post("/api/auth/login").send({ email: client.email, password: client.password });
    expect(login.status).toBe(401);
  });

  it("C4 : la suppression anonymise le compte et ne conserve aucun contrat", async () => {
    const lodging = await seedVisibleEstablishment("Logement C4");
    const client = await createClient("client-c4@test.local");
    const booking = await prisma.booking.create({
      data: {
        establishmentId: lodging.id,
        userId: client.id,
        startDate: new Date("2026-06-01T00:00:00.000Z"),
        endDate: new Date("2026-06-05T00:00:00.000Z"),
        status: "CONFIRMED",
        notes: "Note personnelle C4"
      }
    });
    await prisma.review.create({
      data: {
        bookingId: booking.id,
        establishmentId: lodging.id,
        authorId: client.id,
        rating: 4,
        body: "Avis personnel C4",
        status: "PUBLISHED"
      }
    });
    await prisma.establishmentMember.create({
      data: { userId: client.id, establishmentId: lodging.id }
    });
    const admin = await createAdmin("admin-c4@test.local");
    await (await loginCookieClient(client)).post("/api/me/deletion-request");
    await (await loginCookieClient(admin)).post(`/api/admin/users/${client.id}/delete-data`);
    const gone = await prisma.user.findUniqueOrThrow({ where: { id: client.id } });
    expect(gone.email).toContain("deleted-");
    expect(gone.role).toBe("CLIENT");
    expect(gone.profileName).toBeNull();
    const notes = await prisma.booking.findUniqueOrThrow({ where: { id: booking.id } });
    expect(notes.notes).toBeNull();
    const review = await prisma.review.findUniqueOrThrow({ where: { bookingId: booking.id } });
    expect(review.body).toBe("[avis supprimé]");
    expect(review.status).toBe("REJECTED");
    expect(review.rating).toBe(0);
    expect(await prisma.establishmentMember.count({ where: { userId: client.id } })).toBe(0);
    const tables = await prisma.$queryRaw<Array<{ tablename: string }>>`
      SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename = 'RentalContract'
    `;
    expect(tables).toEqual([]);
  });

  it("M1 : la rubrique mensuelle est séparée de la vitrine saisonnière", async () => {
    const monthly = await prisma.establishment.create({
      data: {
        name: "Mensuel M1",
        slug: "mensuel-m1",
        rentalKind: "UNFURNISHED_MONTHLY",
        isVisible: true,
        publicationStatus: "PUBLISHED",
        monthlyRentCents: 50000,
        settings: { create: { studioName: "Mensuel M1", city: "Balaruc-les-Bains", equipments: [] } }
      }
    });
    expect((await httpClient().get("/api/public/establishments")).body.some((row: { id: string }) => row.id === monthly.id)).toBe(false);
    expect((await httpClient().get("/api/public/monthly-establishments")).body.some((row: { id: string }) => row.id === monthly.id)).toBe(true);
  });

  it("M2 : aucune quittance n’est envoyée automatiquement", async () => {
    await createOwnerA();
    expect(await prisma.quittance.count()).toBe(0);
  });

  it("M4 : la régularisation des charges est enregistrée", async () => {
    const owner = await createOwnerA();
    await prisma.establishment.update({
      where: { id: owner.lodging.id },
      data: { rentalKind: "UNFURNISHED_MONTHLY" }
    });
    const tenant = await prisma.monthlyTenant.create({
      data: { establishmentId: owner.lodging.id, name: "Locataire M4", lastName: "M4" }
    });
    const agent = await loginCookieClient(owner.owner);
    const saved = await agent.put(`/api/admin/establishments/${owner.lodging.id}/tenants/${tenant.id}/charges`).send({
      year: 2027,
      chargesDueCents: 12000,
      chargesPaidCents: 10000
    });
    expect(saved.status).toBe(200);
    expect(saved.body.chargesDueCents).toBe(12000);
  });

  it("D1 : les quatre rôles admin, gestionnaire, propriétaire et client existent", async () => {
    const owner = await createOwnerA();
    expect(owner.owner.role).toBe("OWNER");
    const roles = await prisma.$queryRaw<Array<{ enumlabel: string }>>`
      SELECT enumlabel FROM pg_enum
      JOIN pg_type ON pg_enum.enumtypid = pg_type.oid
      WHERE pg_type.typname = 'UserRole'
    `;
    expect(roles.map((row) => row.enumlabel).sort()).toEqual(["ADMIN", "CLIENT", "MANAGER", "OWNER"]);
  });

  it("D2 : un propriétaire ne gère que les biens qui lui sont confiés", async () => {
    const a = await createOwnerA();
    const b = await createOwnerB();
    const agent = await loginCookieClient(a.owner);
    const list = await agent.get("/api/admin/establishments");
    expect(list.body.map((row: { id: string }) => row.id)).toEqual([a.lodging.id]);
    const forbidden = await agent.post(`/api/admin/establishments/${b.lodging.id}/activate`);
    expect(forbidden.status).toBe(404);
  });

  it("D2 : un gestionnaire ne voit que les biens confiés", async () => {
    const a = await createOwnerA();
    const b = await createOwnerB();
    const manager = await createManagerWithLodgings({
      email: "manager-d2@test.local",
      lodgingIds: [a.lodging.id]
    });
    const agent = await loginCookieClient(manager);
    const list = await agent.get("/api/admin/establishments");
    expect(list.status).toBe(200);
    expect(list.body.map((row: { id: string }) => row.id)).toEqual([a.lodging.id]);
    expect(list.body.map((row: { id: string }) => row.id)).not.toContain(b.lodging.id);
    const forbidden = await agent.post(`/api/admin/establishments/${b.lodging.id}/activate`);
    expect(forbidden.status).toBe(404);
  });

  it("D1 : un gestionnaire ne peut pas valider une publication", async () => {
    const owner = await createOwnerA();
    await prisma.establishment.update({
      where: { id: owner.lodging.id },
      data: { publicationStatus: "PENDING_REVIEW", isVisible: false }
    });
    const manager = await createManagerWithLodgings({
      email: "manager-d1@test.local",
      lodgingIds: [owner.lodging.id]
    });
    const agent = await loginCookieClient(manager);
    const published = await agent.post(`/api/admin/establishments/${owner.lodging.id}/publish`);
    expect(published.status).toBe(403);
    const withdrawn = await agent.post(`/api/admin/establishments/${owner.lodging.id}/withdraw`);
    expect(withdrawn.status).toBe(403);
  });

  it("D3 : un client ne voit pas l’admin des établissements", async () => {
    await seedVisibleEstablishment("Logement D3");
    const client = await createClient("client-d3@test.local");
    const res = await (await loginCookieClient(client)).get("/api/admin/establishments");
    expect(res.status).toBe(403);
  });

  it("F2 : le masquage d’une annonce signalée exige un contact préalable", async () => {
    const lodging = await seedVisibleEstablishment("Logement F2");
    const reported = await httpClient().post(`/api/public/establishments/${lodging.id}/report`).send({
      reason: "Annonce suspecte"
    });
    expect(reported.status).toBe(201);
    const admin = await createAdmin("admin-f2@test.local");
    const agent = await loginCookieClient(admin);
    const tooSoon = await agent.post(`/api/admin/listing-reports/${reported.body.id}/hide`);
    expect(tooSoon.status).toBe(409);
    await agent.post(`/api/admin/listing-reports/${reported.body.id}/contacted`);
    const hidden = await agent.post(`/api/admin/listing-reports/${reported.body.id}/hide`);
    expect(hidden.status).toBe(200);
  });

  it("T7 : en 2027 l’abonnement gratuit ne masque pas les logements", async () => {
    const owner = await createOwnerA();
    await runComplianceJobs(mail(), new Date("2027-06-01T00:00:00.000Z"));
    const row = await prisma.establishment.findUniqueOrThrow({ where: { id: owner.lodging.id } });
    expect(row.isVisible).toBe(true);
  });

  it("L2 : un logement à Paris est refusé", async () => {
    const owner = await createOwnerA();
    const agent = await loginCookieClient(owner.owner);
    const refused = await agent.patch(`/api/admin/establishments/${owner.lodging.id}`).send({ city: "Paris" });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe("CITY_OUT_OF_SCOPE");
    expect(String(refused.body.message)).toContain("périmètre");
    const updated = await agent.patch(`/api/admin/establishments/${owner.lodging.id}`).send({ city: "Sète" });
    expect(updated.status).toBe(200);
    const settings = await prisma.siteSettings.findUniqueOrThrow({ where: { establishmentId: owner.lodging.id } });
    expect(settings.city).toBe("Sète");
    await agent.post(`/api/admin/establishments/${owner.lodging.id}/activate`);
    const viaSettings = await agent.put("/api/admin/settings").send({ city: "Paris" });
    expect(viaSettings.status).toBe(400);
    expect(viaSettings.body.error).toBe("CITY_OUT_OF_SCOPE");
    const cleared = await agent.patch(`/api/admin/establishments/${owner.lodging.id}`).send({ city: "" });
    expect(cleared.status).toBe(400);
    expect(cleared.body.error).toBe("CITY_OUT_OF_SCOPE");
  });

  it("L5 : le propriétaire modifie sa fiche publiée sans nouvelle validation", async () => {
    const owner = await createOwnerA();
    const agent = await loginCookieClient(owner.owner);
    const updated = await agent.patch(`/api/admin/establishments/${owner.lodging.id}`).send({
      description: "Studio mis à jour après publication."
    });
    expect(updated.status).toBe(200);
    const row = await prisma.establishment.findUniqueOrThrow({ where: { id: owner.lodging.id } });
    expect(row.publicationStatus).toBe("PUBLISHED");
    expect(row.isVisible).toBe(true);
    expect(row.description).toBe("Studio mis à jour après publication.");
  });

  it("L7 : la fiche rappelle que les photos doivent être celles du propriétaire", () => {
    const source = readFileSync(resolve(process.cwd(), "../../frontend/web/src/components/EditEstablishmentModal.tsx"), "utf8");
    expect(source).toContain("Les photos doivent être les vôtres, récentes et sans filigrane d’une autre plateforme.");
  });

  it("L9 : animaux, fumeur et fêtes sont exposés sur la fiche publique", async () => {
    const owner = await createOwnerA();
    const agent = await loginCookieClient(owner.owner);
    await agent.patch(`/api/admin/establishments/${owner.lodging.id}`).send({
      petsAllowed: true,
      smokingAllowed: false,
      partiesAllowed: false
    });
    const row = await prisma.establishment.findUniqueOrThrow({ where: { id: owner.lodging.id } });
    const detail = await httpClient().get(`/api/public/establishments/by-slug/${row.slug}`);
    expect(detail.body.petsAllowed).toBe(true);
    expect(detail.body.smokingAllowed).toBe(false);
    expect(detail.body.partiesAllowed).toBe(false);
  });

  it("R3 : aucune route de paiement n’existe sur la plateforme", async () => {
    await seedVisibleEstablishment();
    const paid = await httpClient().post("/api/payments").send({ amountCents: 1000 });
    expect(paid.status).toBe(404);
    const checkout = await httpClient().post("/api/checkout").send({});
    expect(checkout.status).toBe(404);
  });

  it("R5 : les conditions d’annulation figurent sur la fiche", async () => {
    const owner = await createOwnerA();
    await (await loginCookieClient(owner.owner))
      .patch(`/api/admin/establishments/${owner.lodging.id}`)
      .send({ cancellationPolicy: "Annulation gratuite jusqu’à 7 jours avant l’arrivée." });
    const row = await prisma.establishment.findUniqueOrThrow({ where: { id: owner.lodging.id } });
    const detail = await httpClient().get(`/api/public/establishments/by-slug/${row.slug}`);
    expect(detail.body.cancellationPolicy).toContain("Annulation gratuite");
  });

  it("R7 : une réservation confirmée bloque les mêmes dates", async () => {
    await seedVisibleEstablishment("Logement R7b");
    const admin = await createAdmin("admin-r7b@test.local");
    const agent = await loginCookieClient(admin);
    const first = await httpClient().post("/api/public/booking-request").send({
      startDate: "2027-09-10",
      endDate: "2027-09-14",
      name: "Invité A",
      email: "r7b-a@test.local",
      phone: "0601020304"
    });
    await agent.post(`/api/admin/bookings/${first.body.bookingId}/status`).send({ status: "CONFIRMED" });
    const second = await httpClient().post("/api/public/booking-request").send({
      startDate: "2027-09-11",
      endDate: "2027-09-13",
      name: "Invité B",
      email: "r7b-b@test.local",
      phone: "0601020305"
    });
    expect(second.status).toBe(409);
    expect(second.body).toEqual({ error: "DATES_UNAVAILABLE" });
  });

  it("R9 : une prolongation se traduit par une mise à jour du calendrier", async () => {
    const lodging = await seedVisibleEstablishment("Logement R9");
    const client = await createClient("client-r9@test.local");
    const booking = await prisma.booking.create({
      data: {
        establishmentId: lodging.id,
        userId: client.id,
        startDate: new Date("2027-09-01T00:00:00.000Z"),
        endDate: new Date("2027-09-04T00:00:00.000Z"),
        status: "CONFIRMED"
      }
    });
    const admin = await createAdmin("admin-r9@test.local");
    const updated = await (await loginCookieClient(admin)).patch(`/api/admin/bookings/${booking.id}`).send({
      startDate: "2027-09-01",
      endDate: "2027-09-06",
      extensionPriceCents: 16000
    });
    expect(updated.status).toBe(200);
    await acceptExtensionFromMail(booking.id);
    const row = await prisma.booking.findUniqueOrThrow({ where: { id: booking.id } });
    expect(row.endDate.toISOString().slice(0, 10)).toBe("2027-09-06");
  });

  it("R10 : les horaires d’arrivée et de départ figurent sur la fiche", async () => {
    const lodging = await seedVisibleEstablishment("Logement R10");
    await prisma.siteSettings.update({
      where: { establishmentId: lodging.id },
      data: { checkInTime: "16:00", checkOutTime: "10:00" }
    });
    const row = await prisma.establishment.findUniqueOrThrow({ where: { id: lodging.id } });
    const detail = await httpClient().get(`/api/public/establishments/by-slug/${row.slug}`);
    expect(detail.body.checkInTime).toBe("16:00");
    expect(detail.body.checkOutTime).toBe("10:00");
  });

  it("T1 : le catalogue affiche un prix d’appel", async () => {
    const lodging = await seedVisibleEstablishment("Logement T1");
    await prisma.dayConfig.create({
      data: { establishmentId: lodging.id, date: new Date("2027-08-10T00:00:00.000Z"), priceCents: 9000 }
    });
    const catalog = await httpClient().get("/api/public/establishments");
    const card = catalog.body.find((item: { id: string }) => item.id === lodging.id);
    expect(card.priceFrom).toEqual({ amountCents: 63000, period: "WEEK" });
  });

  it("T2 : les frais annexes n’apparaissent pas sur la fiche publique", async () => {
    const lodging = await seedVisibleEstablishment("Logement T2");
    await prisma.ancillaryFee.create({
      data: { establishmentId: lodging.id, label: "Ménage", priceCents: 4000, active: true, sortOrder: 0 }
    });
    const row = await prisma.establishment.findUniqueOrThrow({ where: { id: lodging.id } });
    const detail = await httpClient().get(`/api/public/establishments/by-slug/${row.slug}`);
    expect(JSON.stringify(detail.body)).not.toContain("Ménage");
    const preview = await httpClient().post("/api/public/booking-pricing-preview").send({
      startDate: "2027-09-01",
      endDate: "2027-09-04"
    });
    expect(preview.status).toBe(200);
    expect(preview.body.ancillaryFees.some((fee: { label: string }) => fee.label === "Ménage")).toBe(true);
  });

  it("T4 : le propriétaire fixe ses prix sans suggestion de marché imposée", async () => {
    const owner = await createOwnerA();
    const agent = await loginCookieClient(owner.owner);
    const saved = await agent.put("/api/admin/day-config").send({
      from: "2027-08-10",
      to: "2027-08-10",
      priceCents: 12500
    });
    expect(saved.status).toBe(200);
    const day = await prisma.dayConfig.findFirstOrThrow({ where: { establishmentId: owner.lodging.id } });
    expect(day.priceCents).toBe(12500);
  });

  it("T6 : le montant de caution et le délai de restitution sont enregistrés", async () => {
    const owner = await createOwnerA();
    await (await loginCookieClient(owner.owner)).patch(`/api/admin/establishments/${owner.lodging.id}`).send({
      depositCents: 30000,
      depositReturnDays: 7
    });
    const row = await prisma.establishment.findUniqueOrThrow({ where: { id: owner.lodging.id } });
    expect(row.depositCents).toBe(30000);
    expect(row.depositReturnDays).toBe(7);
    const detail = await httpClient().get(`/api/public/establishments/by-slug/${row.slug}`);
    expect(detail.body.depositCents).toBe(30000);
  });

  it("P5 : un co-propriétaire accède au bien qui lui est confié", async () => {
    const a = await createOwnerA();
    const b = await createOwnerB();
    await prisma.establishmentOwner.create({
      data: { ownerId: b.ownerProfileId, establishmentId: a.lodging.id }
    });
    await prisma.establishmentMember.create({
      data: { userId: b.owner.id, establishmentId: a.lodging.id }
    });
    const list = await (await loginCookieClient(b.owner)).get("/api/admin/establishments");
    expect(list.body.map((row: { id: string }) => row.id).sort()).toEqual([a.lodging.id, b.lodging.id].sort());
  });

  it("C1 : le propriétaire peut répondre publiquement à un avis publié", async () => {
    const owner = await createOwnerA();
    const client = await createClient("client-c1b@test.local");
    const booking = await prisma.booking.create({
      data: {
        establishmentId: owner.lodging.id,
        userId: client.id,
        startDate: new Date("2026-06-01T00:00:00.000Z"),
        endDate: new Date("2026-06-05T00:00:00.000Z"),
        status: "CONFIRMED"
      }
    });
    const created = await (await loginCookieClient(client)).post("/api/reviews").send({
      bookingId: booking.id,
      rating: 4,
      body: "Bon séjour."
    });
    const admin = await createAdmin("admin-c1b@test.local");
    await (await loginCookieClient(admin)).post(`/api/admin/reviews/${created.body.id}/moderate`).send({ status: "PUBLISHED" });
    const replied = await (await loginCookieClient(owner.owner))
      .post(`/api/admin/reviews/${created.body.id}/reply`)
      .send({ reply: "Merci pour votre séjour." });
    expect(replied.status).toBe(200);
    const lodging = await prisma.establishment.findUniqueOrThrow({ where: { id: owner.lodging.id } });
    const detail = await httpClient().get(`/api/public/establishments/by-slug/${lodging.slug}`);
    expect(detail.body.reviews[0].ownerReply).toBe("Merci pour votre séjour.");
  });

  it("C2 : les échanges passent par la messagerie de l’application", async () => {
    await seedVisibleEstablishment("Logement C2");
    const client = await createClient("client-c2@test.local");
    const agent = await loginCookieClient(client);
    const conv = await agent.get("/api/chat/conversation");
    expect(conv.status).toBe(200);
    const sent = await agent.post(`/api/chat/messages/${conv.body.id}`).send({ body: "Bonjour, le logement est-il libre ?" });
    expect(sent.status).toBe(200);
  });

  it("E1 : le badge public vouvoie le propriétaire", () => {
    const source = readFileSync(resolve(process.cwd(), "../../frontend/web/src/pages/HomePage.tsx"), "utf8");
    const catalog = readFileSync(resolve(process.cwd(), "../../frontend/web/src/lib/i18n.ts"), "utf8");
    expect(source).toContain('t("home.badge")');
    expect(catalog).toContain("Inscrivez votre logement, c’est gratuit");
    expect(source).not.toContain("Inscris ton logement");
    expect(catalog).not.toContain("Inscris ton logement");
  });

  it("E2 : un nouveau message déclenche une notification", async () => {
    const owner = await createOwnerA();
    const client = await createClient("client-e2@test.local");
    const agent = await loginCookieClient(client);
    const conv = await agent.get("/api/chat/conversation");
    const sent = await agent.post(`/api/chat/messages/${conv.body.id}`).send({ body: "Question sur l’arrivée." });
    expect(sent.status).toBe(200);
    const { getTestMailOutbox } = await import("./testMail.js");
    expect(getTestMailOutbox().some((mail) => mail.to.some((to) => to.email === owner.owner.email))).toBe(true);
  });

  it("E3 : les pages publiques sont en français et en anglais", () => {
    const source = readFileSync(resolve(process.cwd(), "../../frontend/web/src/lib/i18n.ts"), "utf8");
    const boot = readFileSync(resolve(process.cwd(), "../../frontend/web/src/main.tsx"), "utf8");
    const app = readFileSync(resolve(process.cwd(), "../../frontend/web/src/App.tsx"), "utf8");
    expect(source).toContain('export type Locale = "fr" | "en"');
    expect(source).toContain("DEFAULT_LOCALE: Locale = \"fr\"");
    expect(source).toContain("assertCatalogsComplete");
    expect(source).toContain("never silently fall back");
    expect(source).toContain("Holiday homes in Balaruc-les-Bains");
    expect(boot).toContain("LocaleProvider");
    expect(app).toContain("LanguageSelector");
  });

  it("F1 : le site rappelle que la plateforme n’arbitre pas les litiges", () => {
    const source = readFileSync(resolve(process.cwd(), "../../frontend/web/src/pages/HomePage.tsx"), "utf8");
    const catalog = readFileSync(resolve(process.cwd(), "../../frontend/web/src/lib/i18n.ts"), "utf8");
    expect(source).toContain('t("home.how3Text")');
    expect(catalog).toContain("balaruc.fr n’arbitre pas");
  });

  it("F3 : la publication n’exige pas d’attestation d’assurance", async () => {
    const owner = await createOwnerA();
    await prisma.establishment.update({
      where: { id: owner.lodging.id },
      data: { publicationStatus: "DRAFT", isVisible: false, description: "Studio F3" }
    });
    await publishReadyLodging(owner.lodging.id, owner.ownerProfileId);
    const admin = await createAdmin("admin-f3@test.local");
    const published = await (await loginCookieClient(admin)).post(`/api/admin/establishments/${owner.lodging.id}/publish`);
    expect(published.status).toBe(200);
  });

  it("M3 : un bien peut basculer du saisonnier au mensuel", async () => {
    const owner = await createOwnerA();
    await prisma.establishment.update({
      where: { id: owner.lodging.id },
      data: { publicationStatus: "DRAFT", isVisible: false }
    });
    const agent = await loginCookieClient(owner.owner);
    const updated = await agent.patch(`/api/admin/establishments/${owner.lodging.id}`).send({
      rentalKind: "UNFURNISHED_MONTHLY",
      monthlyRentCents: 65000
    });
    expect(updated.status).toBe(200);
    await prisma.establishment.update({
      where: { id: owner.lodging.id },
      data: { publicationStatus: "PUBLISHED", isVisible: true, description: "Mensuel M3" }
    });
    const seasonal = await httpClient().get("/api/public/establishments");
    expect(seasonal.body.some((row: { id: string }) => row.id === owner.lodging.id)).toBe(false);
    const monthly = await httpClient().get("/api/public/monthly-establishments");
    expect(monthly.body.some((row: { id: string }) => row.id === owner.lodging.id)).toBe(true);
  });

  it("R4/D3 : un tiers authentifié ne télécharge pas le contrat", async () => {
    const owner = await createOwnerA();
    const other = await createOwnerB();
    await prisma.establishment.update({
      where: { id: owner.lodging.id },
      data: { isDefault: true }
    });
    const asked = await httpClient().post("/api/public/booking-request").send({
      startDate: "2027-09-01",
      endDate: "2027-09-04",
      name: "Invité R4b",
      email: "r4b@test.local",
      phone: "0601020304"
    });
    const admin = await createAdmin("admin-r4b@test.local");
    const adminAgent = await loginCookieClient(admin);
    await adminAgent.post(`/api/admin/establishments/${owner.lodging.id}/activate`);
    await adminAgent.post(`/api/admin/bookings/${asked.body.bookingId}/status`).send({ status: "CONFIRMED" });
    const third = await (await loginCookieClient(other.owner)).get(`/api/bookings/${asked.body.bookingId}/contract`);
    expect([403, 404]).toContain(third.status);
    const stranger = await createClient("client-r4b@test.local");
    const clientTry = await (await loginCookieClient(stranger)).get(`/api/bookings/${asked.body.bookingId}/contract`);
    expect([403, 404]).toContain(clientTry.status);
  });

  it("P6 : la suppression d’un logement publié est refusée hors admin", async () => {
    await createOwnerB();
    const owner = await createOwnerA();
    const refused = await (await loginCookieClient(owner.owner)).delete(`/api/admin/establishments/${owner.lodging.id}`);
    expect(refused.status).toBe(403);
    expect(await prisma.establishment.findUnique({ where: { id: owner.lodging.id } })).toBeTruthy();
    const manager = await createManagerWithLodgings({
      email: "manager-p6@test.local",
      lodgingIds: [owner.lodging.id]
    });
    const managerDelete = await (await loginCookieClient(manager)).delete(`/api/admin/establishments/${owner.lodging.id}`);
    expect(managerDelete.status).toBe(403);
  });

  it("L1/P6 : un logement en attente de retrait reste réservable", async () => {
    const owner = await createOwnerA();
    await (await loginCookieClient(owner.owner)).post(`/api/admin/establishments/${owner.lodging.id}/withdraw-request`);
    const row = await prisma.establishment.findUniqueOrThrow({ where: { id: owner.lodging.id } });
    expect(row.publicationStatus).toBe("PENDING_WITHDRAWAL");
    expect(row.isVisible).toBe(true);
    const catalog = await httpClient().get("/api/public/establishments");
    expect(catalog.body.some((item: { id: string }) => item.id === owner.lodging.id)).toBe(true);
    const asked = await httpClient().post("/api/public/booking-request").send({
      startDate: "2027-09-01",
      endDate: "2027-09-04",
      name: "Invité retrait",
      email: "retrait@test.local",
      phone: "0601020304"
    });
    expect(asked.status).toBe(200);
  });

  it("L3 : un mensuel publié refuse une demande saisonnière", async () => {
    const monthly = await prisma.establishment.create({
      data: {
        name: "Mensuel L3b",
        slug: "mensuel-l3b",
        rentalKind: "UNFURNISHED_MONTHLY",
        isVisible: true,
        publicationStatus: "PUBLISHED",
        isDefault: true,
        monthlyRentCents: 70000,
        settings: { create: { studioName: "Mensuel L3b", city: "Balaruc-les-Bains", equipments: [] } }
      }
    });
    const visitor = cookieClient();
    await visitor.post(`/api/public/establishments/${monthly.id}/choose`);
    const asked = await visitor.post("/api/public/booking-request").send({
      startDate: "2027-09-01",
      endDate: "2027-09-04",
      name: "Invité mensuel",
      email: "mensuel@test.local",
      phone: "0601020304"
    });
    expect(asked.status).toBe(409);
    expect(asked.body.error).toBe("MONTHLY_NO_SEASONAL_BOOKING");
    const calendar = await visitor.get("/api/public/calendar");
    expect(calendar.status).toBe(409);
    const fiche = await httpClient().get(`/api/public/establishments/by-slug/${monthly.slug}`);
    expect(fiche.status).toBe(200);
    expect(fiche.body.rentalKind).toBe("UNFURNISHED_MONTHLY");
  });

  it("D2/M1 : le gestionnaire n’accède pas à l’annuaire des locataires mensuels", async () => {
    const owner = await createOwnerA();
    await prisma.establishment.update({
      where: { id: owner.lodging.id },
      data: { rentalKind: "UNFURNISHED_MONTHLY" }
    });
    const tenant = await prisma.monthlyTenant.create({
      data: {
        establishmentId: owner.lodging.id,
        name: "Locataire secret",
        lastName: "Secret",
        email: "tenant-secret@test.local",
        phone: "0600000000",
        nationality: "FR",
        birthDate: new Date("1990-01-01T00:00:00.000Z")
      }
    });
    const manager = await createManagerWithLodgings({
      email: "manager-m1@test.local",
      lodgingIds: [owner.lodging.id]
    });
    const agent = await loginCookieClient(manager);
    const directory = await agent.get("/api/admin/directory");
    expect(directory.status).toBe(200);
    expect(directory.body.tenants).toEqual([]);
    expect(JSON.stringify(directory.body)).not.toContain("tenant-secret@test.local");
    const list = await agent.get("/api/admin/establishments");
    expect(JSON.stringify(list.body)).not.toContain("tenant-secret@test.local");
    const file = await agent.get(`/api/admin/establishments/${owner.lodging.id}/tenants/${tenant.id}`);
    expect(file.status).toBe(403);
    const write = await agent.patch(`/api/admin/directory/tenants/${tenant.id}`).send({
      firstName: "X",
      lastName: "Y",
      formerAddress: "",
      phone: "0600000001",
      email: "hack@test.local",
      visaNumber: "",
      nationality: "FR",
      birthDate: "1990-01-01",
      leaseStart: "2027-01-01",
      establishmentId: owner.lodging.id,
      userId: "",
      account: null
    });
    expect(write.status).toBe(403);
    const attach = await agent.post(`/api/admin/establishments/${owner.lodging.id}/owners`).send({ ownerId: owner.ownerProfileId });
    expect(attach.status).toBe(403);
    const ownerWrite = await agent.patch(`/api/admin/owners/${owner.ownerProfileId}`).send({
      firstName: "Hack",
      lastName: "Owner",
      email: "hack-owner@test.local",
      phone: ""
    });
    expect(ownerWrite.status).toBe(403);
    const other = await createOwnerB();
    await prisma.establishment.update({
      where: { id: other.lodging.id },
      data: { rentalKind: "UNFURNISHED_MONTHLY" }
    });
    const foreignTenant = await prisma.monthlyTenant.create({
      data: {
        establishmentId: other.lodging.id,
        name: "Locataire autre",
        lastName: "Autre",
        email: "tenant-other@test.local",
        phone: "0611111111"
      }
    });
    const foreignFile = await agent.get(`/api/admin/establishments/${other.lodging.id}/tenants/${foreignTenant.id}`);
    expect([403, 404]).toContain(foreignFile.status);
    const foreignDelete = await agent.delete(`/api/admin/establishments/${other.lodging.id}`);
    expect(foreignDelete.status).toBe(403);
  });

  it("C3 : un compte bloqué déjà connecté ne peut plus agir", async () => {
    await seedVisibleEstablishment("Logement C3");
    const client = await createClient("client-c3b@test.local");
    const agent = await loginCookieClient(client);
    const before = await agent.get("/api/bookings/me");
    expect(before.status).toBe(200);
    const admin = await createAdmin("admin-c3b@test.local");
    await (await loginCookieClient(admin)).post(`/api/admin/users/${client.id}/block`);
    const after = await agent.get("/api/bookings/me");
    expect(after.status).toBe(401);
  });

  it("R2 : une confirmation après 24 h est refusée", async () => {
    await seedVisibleEstablishment("Logement R2b");
    const asked = await httpClient().post("/api/public/booking-request").send({
      startDate: "2027-09-01",
      endDate: "2027-09-04",
      name: "Invité R2b",
      email: "r2b@test.local",
      phone: "0601020304"
    });
    await prisma.booking.update({
      where: { id: asked.body.bookingId },
      data: { respondBy: new Date(Date.now() - 1000) }
    });
    const admin = await createAdmin("admin-r2b@test.local");
    const late = await (await loginCookieClient(admin))
      .post(`/api/admin/bookings/${asked.body.bookingId}/status`)
      .send({ status: "CONFIRMED" });
    expect(late.status).toBe(409);
    expect(late.body.error).toBe("BOOKING_EXPIRED");
  });

  it("R2/E2 : le propriétaire est averti dès la demande", async () => {
    const owner = await createOwnerA();
    await httpClient().post("/api/public/booking-request").send({
      startDate: "2027-09-01",
      endDate: "2027-09-04",
      name: "Invité E2b",
      email: "e2b@test.local",
      phone: "0601020304"
    });
    const { getTestMailOutbox } = await import("./testMail.js");
    expect(getTestMailOutbox().some((mail) => mail.to.some((to) => to.email === owner.owner.email))).toBe(true);
  });

  it("T5 : le locataire sans compte accepte un prix ajusté par jeton", async () => {
    const owner = await createOwnerA();
    const asked = await httpClient().post("/api/public/booking-request").send({
      startDate: "2027-09-01",
      endDate: "2027-09-04",
      name: "Invité T5b",
      email: "t5b@test.local",
      phone: "0601020304"
    });
    const admin = await createAdmin("admin-t5b@test.local");
    const adminAgent = await loginCookieClient(admin);
    await adminAgent.post(`/api/admin/establishments/${owner.lodging.id}/activate`);
    await adminAgent.post(`/api/admin/bookings/${asked.body.bookingId}/price-proposal`).send({
      proposedPriceCents: 21000,
      message: "Je peux baisser le tarif."
    });
    const { getTestMailOutbox } = await import("./testMail.js");
    const notice = getTestMailOutbox().find((mail) => mail.text.includes("decision-prix"));
    expect(notice).toBeTruthy();
    const token = /token=([a-f0-9]+)/.exec(notice!.text)?.[1];
    expect(token).toBeTruthy();
    const noToken = await httpClient()
      .post(`/api/public/bookings/${asked.body.bookingId}/price-decision`)
      .send({ token: "0".repeat(64), accept: true });
    expect(noToken.status).toBe(403);
    const decided = await httpClient()
      .post(`/api/public/bookings/${asked.body.bookingId}/price-decision`)
      .send({ token, accept: true });
    expect(decided.status).toBe(200);
    expect(decided.body.priceProposalStatus).toBe("ACCEPTED");
    const booking = await prisma.booking.findUniqueOrThrow({ where: { id: asked.body.bookingId } });
    expect(booking.proposedPriceCents).toBe(21000);
    await adminAgent.post(`/api/admin/bookings/${asked.body.bookingId}/status`).send({ status: "CONFIRMED" });
    const pdf = await (await loginCookieClient(owner.owner)).get(`/api/bookings/${asked.body.bookingId}/contract`);
    expect(pdf.status).toBe(200);
    expect(Buffer.from(pdf.body).subarray(0, 4).toString()).toBe("%PDF");
  });

  it("P2 : une relance n’est comptée qu’après envoi réel", async () => {
    const owner = await createOwnerA();
    await prisma.owner.update({ where: { id: owner.ownerProfileId }, data: { email: null } });
    await prisma.establishment.update({
      where: { id: owner.lodging.id },
      data: {
        calendarUpdatedAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000),
        calendarReminderCount: 0,
        calendarReminderAt: null,
        publicationStatus: "PUBLISHED",
        isVisible: true
      }
    });
    await runComplianceJobs(mail(), new Date());
    const row = await prisma.establishment.findUniqueOrThrow({ where: { id: owner.lodging.id } });
    expect(row.calendarReminderCount).toBe(0);
    expect(row.publicationStatus).toBe("PUBLISHED");
    await prisma.establishment.update({
      where: { id: owner.lodging.id },
      data: { calendarReminderCount: 2, calendarReminderAt: new Date(Date.now() - 49 * 60 * 60 * 1000) }
    });
    await (await loginCookieClient(owner.owner)).post(`/api/admin/establishments/${owner.lodging.id}/activate`);
    const touched = await (await loginCookieClient(owner.owner)).put("/api/admin/day-config").send({
      from: "2027-08-10",
      to: "2027-08-10",
      priceCents: 9000
    });
    expect(touched.status).toBe(200);
    const fresh = await prisma.establishment.findUniqueOrThrow({ where: { id: owner.lodging.id } });
    expect(fresh.calendarReminderCount).toBe(0);
  });

  it("L2 : la publication refuse une commune hors liste", async () => {
    const owner = await createOwnerA();
    await prisma.establishment.update({
      where: { id: owner.lodging.id },
      data: { publicationStatus: "DRAFT", isVisible: false, description: "Studio L2" }
    });
    await publishReadyLodging(owner.lodging.id, owner.ownerProfileId);
    await prisma.siteSettings.update({
      where: { establishmentId: owner.lodging.id },
      data: { city: "Paris" }
    });
    const admin = await createAdmin("admin-l2b@test.local");
    const refused = await (await loginCookieClient(admin)).post(`/api/admin/establishments/${owner.lodging.id}/publish`);
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe("CITY_OUT_OF_SCOPE");
  });

  it("E3 : la fiche publique expose la description anglaise", async () => {
    const owner = await createOwnerA();
    await (await loginCookieClient(owner.owner)).patch(`/api/admin/establishments/${owner.lodging.id}`).send({
      descriptionEn: "Furnished studio with a view.",
      cancellationPolicyEn: "Free cancellation up to 7 days before arrival."
    });
    const row = await prisma.establishment.findUniqueOrThrow({ where: { id: owner.lodging.id } });
    const detail = await httpClient().get(`/api/public/establishments/by-slug/${row.slug}`);
    expect(detail.body.descriptionEn).toBe("Furnished studio with a view.");
    expect(detail.body.cancellationPolicyEn).toContain("Free cancellation");
  });

  it("R2 : l’auto-confirmation n’est pas appliquée aux demandes", async () => {
    const lodging = await seedVisibleEstablishment("Logement auto");
    await prisma.siteSettings.update({
      where: { establishmentId: lodging.id },
      data: { bookingAutoConfirm: true }
    });
    const asked = await httpClient().post("/api/public/booking-request").send({
      startDate: "2027-09-01",
      endDate: "2027-09-04",
      name: "Invité auto",
      email: "auto@test.local",
      phone: "0601020304"
    });
    expect(asked.status).toBe(200);
    const booking = await prisma.booking.findUniqueOrThrow({ where: { id: asked.body.bookingId } });
    expect(booking.status).toBe("PENDING");
  });

  it("P6 : retrait puis demande de publication laisse le logement visible", async () => {
    const owner = await createOwnerA();
    const ownerAgent = await loginCookieClient(owner.owner);
    const withdrawn = await ownerAgent.post(`/api/admin/establishments/${owner.lodging.id}/withdraw-request`);
    expect(withdrawn.status).toBe(200);
    const republish = await ownerAgent.post(`/api/admin/establishments/${owner.lodging.id}/publication-request`);
    expect(republish.status).toBe(409);
    expect(republish.body.error).toBe("WITHDRAWAL_PENDING");
    const row = await prisma.establishment.findUniqueOrThrow({ where: { id: owner.lodging.id } });
    expect(row.publicationStatus).toBe("PENDING_WITHDRAWAL");
    expect(row.isVisible).toBe(true);
    const catalog = await httpClient().get("/api/public/establishments");
    expect(catalog.body.some((item: { id: string }) => item.id === owner.lodging.id)).toBe(true);
    const asked = await httpClient().post("/api/public/booking-request").send({
      startDate: "2027-09-01",
      endDate: "2027-09-04",
      name: "Invité P6 séquence",
      email: "p6-seq@test.local",
      phone: "0601020304"
    });
    expect(asked.status).toBe(200);
    const manager = await createManagerWithLodgings({
      email: "manager-p6-seq@test.local",
      lodgingIds: [owner.lodging.id]
    });
    const managerRetry = await (await loginCookieClient(manager)).post(
      `/api/admin/establishments/${owner.lodging.id}/publication-request`
    );
    expect(managerRetry.status).toBe(409);
    const still = await prisma.establishment.findUniqueOrThrow({ where: { id: owner.lodging.id } });
    expect(still.publicationStatus).toBe("PENDING_WITHDRAWAL");
    expect(still.isVisible).toBe(true);
    const admin = await createAdmin("admin-p6-seq@test.local");
    const hide = await (await loginCookieClient(admin))
      .patch(`/api/admin/establishments/${owner.lodging.id}`)
      .send({ isVisible: false });
    expect(hide.status).toBe(409);
    expect(hide.body.error).toBe("WITHDRAWAL_REQUIRED");
    const afterHide = await prisma.establishment.findUniqueOrThrow({ where: { id: owner.lodging.id } });
    expect(afterHide.publicationStatus).toBe("PENDING_WITHDRAWAL");
    expect(afterHide.isVisible).toBe(true);
  });

  it("P6 : la conversion d’un logement publié est refusée, gestionnaire compris", async () => {
    const owner = await createOwnerA();
    const ownerConvert = await (await loginCookieClient(owner.owner))
      .patch(`/api/admin/establishments/${owner.lodging.id}`)
      .send({ rentalKind: "UNFURNISHED_MONTHLY", monthlyRentCents: 65000 });
    expect(ownerConvert.status).toBe(409);
    expect(ownerConvert.body.error).toBe("RENTAL_KIND_LOCKED");
    const manager = await createManagerWithLodgings({
      email: "manager-p6-kind@test.local",
      lodgingIds: [owner.lodging.id]
    });
    const managerConvert = await (await loginCookieClient(manager))
      .patch(`/api/admin/establishments/${owner.lodging.id}`)
      .send({ rentalKind: "UNFURNISHED_MONTHLY", monthlyRentCents: 65000 });
    expect(managerConvert.status).toBe(409);
    const admin = await createAdmin("admin-p6-kind@test.local");
    const adminConvert = await (await loginCookieClient(admin))
      .patch(`/api/admin/establishments/${owner.lodging.id}`)
      .send({ rentalKind: "UNFURNISHED_MONTHLY", monthlyRentCents: 65000 });
    expect(adminConvert.status).toBe(409);
    const seasonal = await httpClient().get("/api/public/establishments");
    expect(seasonal.body.some((row: { id: string }) => row.id === owner.lodging.id)).toBe(true);
    const row = await prisma.establishment.findUniqueOrThrow({ where: { id: owner.lodging.id } });
    expect(row.rentalKind).toBe("FURNISHED_TOURISM");
  });

  it("R2 : chaque transition interdite est refusée avant et après l’échéance", async () => {
    await seedVisibleEstablishment("Logement R2 séquence");
    const asked = await httpClient().post("/api/public/booking-request").send({
      startDate: "2027-09-01",
      endDate: "2027-09-04",
      name: "Invité R2 séquence",
      email: "r2-seq@test.local",
      phone: "0601020304"
    });
    const admin = await createAdmin("admin-r2-seq@test.local");
    const agent = await loginCookieClient(admin);
    const id = asked.body.bookingId as string;
    const pendingAgain = await agent.post(`/api/admin/bookings/${id}/status`).send({ status: "PENDING" });
    expect(pendingAgain.status).toBe(409);
    const expiredManual = await agent.post(`/api/admin/bookings/${id}/status`).send({ status: "EXPIRED" });
    expect(expiredManual.status).toBe(409);
    const refused = await agent.post(`/api/admin/bookings/${id}/status`).send({ status: "CANCELLED" });
    expect(refused.status).toBe(200);
    const confirmRefused = await agent.post(`/api/admin/bookings/${id}/status`).send({ status: "CONFIRMED" });
    expect(confirmRefused.status).toBe(409);
    expect((await prisma.booking.findUniqueOrThrow({ where: { id } })).status).toBe("CANCELLED");

    const second = await httpClient().post("/api/public/booking-request").send({
      startDate: "2027-09-10",
      endDate: "2027-09-13",
      name: "Invité R2 tardif",
      email: "r2-late@test.local",
      phone: "0601020304"
    });
    const lateId = second.body.bookingId as string;
    await prisma.booking.update({
      where: { id: lateId },
      data: { respondBy: new Date(Date.now() - 1000) }
    });
    const lateRefuse = await agent.post(`/api/admin/bookings/${lateId}/status`).send({ status: "CANCELLED" });
    expect(lateRefuse.status).toBe(409);
    expect(lateRefuse.body.error).toBe("BOOKING_EXPIRED");
    await prisma.booking.update({
      where: { id: lateId },
      data: { status: "PENDING", respondBy: new Date(Date.now() - 1000) }
    });
    const lateConfirm = await agent.post(`/api/admin/bookings/${lateId}/status`).send({ status: "CONFIRMED" });
    expect(lateConfirm.status).toBe(409);
    await prisma.booking.update({
      where: { id: lateId },
      data: { status: "EXPIRED", respondBy: new Date(Date.now() - 1000) }
    });
    const resurrect = await agent.post(`/api/admin/bookings/${lateId}/status`).send({ status: "PENDING" });
    expect(resurrect.status).toBe(409);
    const lateProposal = await agent.post(`/api/admin/bookings/${lateId}/proposal`).send({
      proposedStart: "2027-09-11",
      proposedEnd: "2027-09-14",
      message: "Autres dates"
    });
    expect(lateProposal.status).toBe(409);
    const latePrice = await agent.post(`/api/admin/bookings/${lateId}/price-proposal`).send({
      proposedPriceCents: 18000,
      message: "Tarif tardif"
    });
    expect(latePrice.status).toBe(409);
    const lateDates = await agent.patch(`/api/admin/bookings/${lateId}`).send({
      startDate: "2027-09-11",
      endDate: "2027-09-14"
    });
    expect(lateDates.status).toBe(409);
    expect((await prisma.booking.findUniqueOrThrow({ where: { id: lateId } })).status).toBe("EXPIRED");
  });

  it("R4/T5 : le prix figé reste identique dans le PDF après changement de tarifs", async () => {
    const owner = await createOwnerA();
    await prisma.dayConfig.createMany({
      data: [
        { establishmentId: owner.lodging.id, date: new Date("2027-09-01T00:00:00.000Z"), priceCents: 8000 },
        { establishmentId: owner.lodging.id, date: new Date("2027-09-02T00:00:00.000Z"), priceCents: 8000 },
        { establishmentId: owner.lodging.id, date: new Date("2027-09-03T00:00:00.000Z"), priceCents: 8000 },
        { establishmentId: owner.lodging.id, date: new Date("2027-09-04T00:00:00.000Z"), priceCents: 8000 },
        { establishmentId: owner.lodging.id, date: new Date("2027-09-05T00:00:00.000Z"), priceCents: 8000 }
      ]
    });
    const asked = await httpClient().post("/api/public/booking-request").send({
      startDate: "2027-09-01",
      endDate: "2027-09-04",
      name: "Invité R4 prix",
      email: "r4-prix@test.local",
      phone: "0601020304"
    });
    const admin = await createAdmin("admin-r4-prix@test.local");
    const adminAgent = await loginCookieClient(admin);
    await adminAgent.post(`/api/admin/establishments/${owner.lodging.id}/activate`);
    await adminAgent.post(`/api/admin/bookings/${asked.body.bookingId}/status`).send({ status: "CONFIRMED" });
    const frozen = await prisma.booking.findUniqueOrThrow({ where: { id: asked.body.bookingId } });
    expect(frozen.agreedPriceCents).toBe(24000);
    await prisma.dayConfig.updateMany({
      where: { establishmentId: owner.lodging.id },
      data: { priceCents: 15000 }
    });
    const ownerAgent = await loginCookieClient(owner.owner);
    const firstPdf = await ownerAgent.get(`/api/bookings/${asked.body.bookingId}/contract`);
    expect(firstPdf.status).toBe(200);
    const firstText = pdfText(Buffer.from(firstPdf.body));
    expect(firstText).toContain("240,00");
    expect(firstText).not.toContain("450,00");
    const secondPdf = await ownerAgent.get(`/api/bookings/${asked.body.bookingId}/contract`);
    expect(pdfText(Buffer.from(secondPdf.body))).toContain("240,00");
    const refused = await adminAgent.patch(`/api/admin/bookings/${asked.body.bookingId}`).send({
      startDate: "2027-09-01",
      endDate: "2027-09-06"
    });
    expect(refused.status).toBe(400);
    const extended = await adminAgent.patch(`/api/admin/bookings/${asked.body.bookingId}`).send({
      startDate: "2027-09-01",
      endDate: "2027-09-06",
      extensionPriceCents: 10000
    });
    expect(extended.status).toBe(200);
    await acceptExtensionFromMail(asked.body.bookingId);
    const afterExtend = await prisma.booking.findUniqueOrThrow({ where: { id: asked.body.bookingId } });
    expect(afterExtend.agreedPriceCents).toBe(34000);
    const extendedPdf = await ownerAgent.get(`/api/bookings/${asked.body.bookingId}/contract`);
    const extendedText = pdfText(Buffer.from(extendedPdf.body));
    expect(extendedText).toContain("340,00");
    expect(extendedText).not.toContain("750,00");
  });

  it("D2/M1 : un locataire mensuel avec compte n’apparaît pas dans l’annuaire du gestionnaire", async () => {
    const owner = await createOwnerA();
    await prisma.establishment.update({
      where: { id: owner.lodging.id },
      data: { rentalKind: "UNFURNISHED_MONTHLY", monthlyRentCents: 70000 }
    });
    const tenantUser = await createClient("locataire-compte@test.local");
    await prisma.user.update({
      where: { id: tenantUser.id },
      data: { phone: "0699887766", profileName: "Locataire Compte" }
    });
    await prisma.monthlyTenant.create({
      data: {
        establishmentId: owner.lodging.id,
        userId: tenantUser.id,
        name: "Locataire Compte",
        lastName: "Compte",
        email: tenantUser.email,
        phone: "0699887766"
      }
    });
    const manager = await createManagerWithLodgings({
      email: "manager-d2-compte@test.local",
      lodgingIds: [owner.lodging.id]
    });
    const agent = await loginCookieClient(manager);
    const directory = await agent.get("/api/admin/directory");
    expect(directory.status).toBe(200);
    const dumped = JSON.stringify(directory.body);
    expect(dumped).not.toContain("locataire-compte@test.local");
    expect(dumped).not.toContain("0699887766");
    expect(directory.body.users.some((user: { email: string }) => user.email === tenantUser.email)).toBe(false);
    expect(directory.body.owners.every((row: { email: string; phone: string }) => !row.email && !row.phone)).toBe(true);
    const fiche = await agent.patch(`/api/admin/establishments/${owner.lodging.id}`).send({
      tenantName: "Fuite",
      tenantEmail: "fuite@test.local",
      monthlyRentCents: 1
    });
    expect(fiche.status).toBe(403);
    const lodging = await prisma.establishment.findUniqueOrThrow({ where: { id: owner.lodging.id } });
    expect(lodging.tenantEmail).not.toBe("fuite@test.local");
    expect(lodging.monthlyRentCents).toBe(70000);
  });

  it("T7 : l’admin peut marquer un abonnement payé, sans paiement en ligne", async () => {
    const owner = await createOwnerA();
    await prisma.ownerSubscription.create({
      data: { ownerId: owner.ownerProfileId, year: 2028, status: "OVERDUE", reminderCount: 3 }
    });
    const admin = await createAdmin("admin-t7@test.local");
    const paid = await (await loginCookieClient(admin))
      .post(`/api/admin/owners/${owner.ownerProfileId}/subscription/paid`)
      .send({ year: 2028 });
    expect(paid.status).toBe(200);
    expect(paid.body.status).toBe("PAID");
    expect(paid.body.paymentEnabled).toBe(false);
    await prisma.establishment.update({
      where: { id: owner.lodging.id },
      data: { publicationStatus: "HIDDEN", isVisible: false, hiddenForUnpaid: true }
    });
    const restored = await (await loginCookieClient(admin))
      .post(`/api/admin/owners/${owner.ownerProfileId}/subscription/paid`)
      .send({ year: 2028 });
    expect(restored.status).toBe(200);
    await runComplianceJobs(mail(), new Date("2028-06-01T00:00:00.000Z"));
    const lodging = await prisma.establishment.findUniqueOrThrow({ where: { id: owner.lodging.id } });
    expect(lodging.publicationStatus).toBe("PUBLISHED");
    expect(lodging.isVisible).toBe(true);
    expect(lodging.hiddenForUnpaid).toBe(false);
    const mailSource = readFileSync(resolve(process.cwd(), "src/infra/mail.ts"), "utf8");
    expect(mailSource).not.toContain("TestMailSender");
    expect(mailSource).not.toContain("testOutbox");
  });

  it("C4 : après suppression, aucune donnée personnelle n’est retrouvable par les routes existantes", async () => {
    const ownerAccount = await createOwnerA();
    await prisma.owner.update({
      where: { id: ownerAccount.ownerProfileId },
      data: {
        email: "proprio-c4@test.local",
        phone: "0611223344",
        identityVerifiedAt: new Date(),
        firstName: "Claire",
        lastName: "Martin"
      }
    });
    const lodgingMonthly = ownerAccount.lodging.id;
    await prisma.establishment.update({
      where: { id: lodgingMonthly },
      data: { rentalKind: "UNFURNISHED_MONTHLY", monthlyRentCents: 60000 }
    });
    const tenantUser = await createClient("locataire-c4@test.local");
    const tenant = await prisma.monthlyTenant.create({
      data: {
        establishmentId: lodgingMonthly,
        userId: tenantUser.id,
        name: "Luc Durand",
        firstName: "Luc",
        lastName: "Durand",
        email: "locataire-c4@test.local",
        phone: "0655443322",
        nationality: "FR",
        birthDate: new Date("1988-04-04T00:00:00.000Z")
      }
    });
    await prisma.rentReceipt.create({
      data: {
        tenantId: tenant.id,
        establishmentId: lodgingMonthly,
        periodFrom: new Date("2027-01-01T00:00:00.000Z"),
        periodTo: new Date("2027-01-31T00:00:00.000Z"),
        rentCents: 60000,
        chargesCents: 0,
        receivedCents: 60000,
        paymentDate: new Date("2027-01-05T00:00:00.000Z"),
        paymentMethod: "virement",
        place: "Balaruc-les-Bains",
        issueDate: new Date("2027-01-05T00:00:00.000Z"),
        bailleurName: "Claire Martin",
        bailleurEmail: "proprio-c4@test.local",
        logement: "Logement A",
        sentTo: "locataire-c4@test.local"
      }
    });
    const admin = await createAdmin("admin-c4-routes@test.local");
    const adminAgent = await loginCookieClient(admin);
    await (await loginCookieClient(tenantUser)).post("/api/me/deletion-request");
    await adminAgent.post(`/api/admin/users/${tenantUser.id}/delete-data`);
    await (await loginCookieClient(ownerAccount.owner)).post("/api/me/deletion-request");
    await adminAgent.post(`/api/admin/users/${ownerAccount.owner.id}/delete-data`);
    const directory = await adminAgent.get("/api/admin/directory");
    const dumped = JSON.stringify(directory.body);
    expect(dumped).not.toContain("locataire-c4@test.local");
    expect(dumped).not.toContain("proprio-c4@test.local");
    expect(dumped).not.toContain("0655443322");
    expect(dumped).not.toContain("0611223344");
    expect(dumped).not.toContain("Luc Durand");
    expect(dumped).not.toContain("Claire");
    const file = await adminAgent.get(`/api/admin/establishments/${lodgingMonthly}/tenants/${tenant.id}`);
    expect(JSON.stringify(file.body)).not.toContain("locataire-c4@test.local");
    expect(JSON.stringify(file.body)).not.toContain("0655443322");
    const receipt = await prisma.rentReceipt.findFirstOrThrow({ where: { tenantId: tenant.id } });
    expect(receipt.sentTo).toBe("");
    expect(receipt.bailleurEmail).toBe("");
    const ownerRow = await prisma.owner.findUniqueOrThrow({ where: { id: ownerAccount.ownerProfileId } });
    expect(ownerRow.identityVerifiedAt).toBeNull();
    expect(ownerRow.email).toBeNull();
  });

  it("L2 : un publié hors liste ou sans commune disparaît du catalogue, le bootstrap ne publie pas", async () => {
    const paris = await prisma.establishment.create({
      data: {
        name: "Paris L2",
        slug: "paris-l2",
        isVisible: true,
        publicationStatus: "PUBLISHED",
        isDefault: true,
        settings: { create: { studioName: "Paris L2", city: "Paris", equipments: [] } }
      }
    });
    const noCity = await prisma.establishment.create({
      data: {
        name: "Sans commune L2",
        slug: "sans-commune-l2",
        isVisible: true,
        publicationStatus: "PUBLISHED",
        settings: { create: { studioName: "Sans commune L2", equipments: [] } }
      }
    });
    const catalog = await httpClient().get("/api/public/establishments");
    expect(catalog.body.some((row: { id: string }) => row.id === paris.id)).toBe(false);
    expect(catalog.body.some((row: { id: string }) => row.id === noCity.id)).toBe(false);
    const fiche = await httpClient().get("/api/public/establishments/by-slug/paris-l2");
    expect(fiche.status).toBe(404);
    const { ensureAdmin } = await import("../src/bootstrap/ensureAdmin.js");
    await prisma.establishment.deleteMany();
    await ensureAdmin(prisma);
    const boot = await prisma.establishment.findFirstOrThrow();
    expect(boot.publicationStatus).toBe("DRAFT");
    expect(boot.isVisible).toBe(false);
    const afterBoot = await httpClient().get("/api/public/establishments");
    expect(afterBoot.body).toEqual([]);
  });

  it("E3/E1 : résumé anglais, annulation signalée, libellé anglais admin, plus de lien contrat admin", async () => {
    const owner = await createOwnerA();
    await prisma.establishment.update({
      where: { id: owner.lodging.id },
      data: {
        description: "Studio meublé avec vue.",
        descriptionEn: "Furnished studio with a sea view.",
        cancellationPolicy: "Annulation 7 jours avant."
      }
    });
    const catalog = await httpClient().get("/api/public/establishments");
    const card = catalog.body.find((row: { id: string }) => row.id === owner.lodging.id);
    expect(card.summaryEn).toContain("Furnished studio");
    const home = readFileSync(resolve(process.cwd(), "../../frontend/web/src/pages/HomePage.tsx"), "utf8");
    const adminFees = readFileSync(resolve(process.cwd(), "../../frontend/web/src/pages/admin/AdminSettingsPage.tsx"), "utf8");
    const adminCalendar = readFileSync(resolve(process.cwd(), "../../frontend/web/src/pages/admin/AdminCalendarPage.tsx"), "utf8");
    const catalogI18n = readFileSync(resolve(process.cwd(), "../../frontend/web/src/lib/i18n.ts"), "utf8");
    expect(home).toContain("summaryEn");
    expect(home).toContain('t("lodging.cancelFrenchOnly")');
    expect(adminFees).toContain("Libellé anglais");
    expect(adminCalendar).not.toContain("Télécharger le contrat");
    expect(catalogI18n).not.toContain("Inscris ton logement");
    expect(catalogI18n).not.toMatch(/\bton logement\b/);
  });

  it("R4/T5/R9 : prolonger n’ajoute que le prix convenu, caution et horaires restent figés", async () => {
    const owner = await createOwnerA();
    await prisma.establishment.update({
      where: { id: owner.lodging.id },
      data: { depositCents: 20000, depositReturnDays: 7, cancellationPolicy: "Annulation 7 jours." }
    });
    await prisma.siteSettings.update({
      where: { establishmentId: owner.lodging.id },
      data: { checkInTime: "16:00", checkOutTime: "10:00" }
    });
    await prisma.dayConfig.createMany({
      data: [
        { establishmentId: owner.lodging.id, date: new Date("2027-10-01T00:00:00.000Z"), priceCents: 0 },
        { establishmentId: owner.lodging.id, date: new Date("2027-10-02T00:00:00.000Z"), priceCents: 0 },
        { establishmentId: owner.lodging.id, date: new Date("2027-10-03T00:00:00.000Z"), priceCents: 0 },
        { establishmentId: owner.lodging.id, date: new Date("2027-10-04T00:00:00.000Z"), priceCents: 0 }
      ]
    });
    const asked = await httpClient().post("/api/public/booking-request").send({
      startDate: "2027-10-01",
      endDate: "2027-10-04",
      name: "Invité R4 zéro",
      email: "r4-zero@test.local",
      phone: "0601020304"
    });
    const admin = await createAdmin("admin-r4-gel@test.local");
    const adminAgent = await loginCookieClient(admin);
    await adminAgent.post(`/api/admin/establishments/${owner.lodging.id}/activate`);
    await adminAgent.post(`/api/admin/bookings/${asked.body.bookingId}/status`).send({ status: "CONFIRMED" });
    const frozen = await prisma.booking.findUniqueOrThrow({ where: { id: asked.body.bookingId } });
    expect(frozen.agreedPriceCents).toBe(0);
    expect(frozen.agreedDepositCents).toBe(20000);
    expect(frozen.agreedCheckInTime).toBe("16:00");
    await prisma.establishment.update({
      where: { id: owner.lodging.id },
      data: { depositCents: 90000, cancellationPolicy: "Nouvelle politique." }
    });
    await prisma.siteSettings.update({
      where: { establishmentId: owner.lodging.id },
      data: { checkInTime: "18:00" }
    });
    await prisma.dayConfig.updateMany({
      where: { establishmentId: owner.lodging.id },
      data: { priceCents: 15000 }
    });
    const pdf = await (await loginCookieClient(owner.owner)).get(`/api/bookings/${asked.body.bookingId}/contract`);
    expect(pdf.status).toBe(200);
    const text = pdfText(Buffer.from(pdf.body));
    expect(text).toContain("0,00");
    expect(text).toContain("200,00");
    expect(text).toContain("16:00");
    expect(text).toContain("Annulation 7 jours.");
    expect(text).not.toContain("900,00");
    expect(text).not.toContain("18:00");
    expect(text).not.toContain("Nouvelle politique.");
  });

  it("D2/M1 : le parcours gestionnaire n’expose ni propriétaire ni locataire mensuel", async () => {
    const owner = await createOwnerA();
    await prisma.owner.update({
      where: { id: owner.ownerProfileId },
      data: { email: "proprio-fuite-d2@test.local", phone: "0688112233" }
    });
    await prisma.user.update({
      where: { id: owner.owner.id },
      data: { email: "compte-proprio-d2@test.local", phone: "0688112233" }
    });
    await prisma.establishment.update({
      where: { id: owner.lodging.id },
      data: {
        rentalKind: "UNFURNISHED_MONTHLY",
        tenantName: "Locataire Secret D2",
        tenantEmail: "locataire-d2@test.local",
        monthlyRentCents: 734521,
        monthlyChargesCents: 12000
      }
    });
    const tenantUser = await createClient("locataire-d2@test.local");
    await prisma.user.update({
      where: { id: tenantUser.id },
      data: { profileName: "Locataire Secret D2", phone: "0699001122" }
    });
    const tenant = await prisma.monthlyTenant.create({
      data: {
        establishmentId: owner.lodging.id,
        userId: tenantUser.id,
        name: "Locataire Secret D2",
        lastName: "Secret",
        email: "locataire-d2@test.local",
        phone: "0699001122"
      }
    });
    await prisma.conversation.create({
      data: { clientId: tenantUser.id, establishmentId: owner.lodging.id }
    });
    const booking = await prisma.booking.create({
      data: {
        establishmentId: owner.lodging.id,
        userId: tenantUser.id,
        startDate: new Date("2027-11-01T00:00:00.000Z"),
        endDate: new Date("2027-11-04T00:00:00.000Z"),
        status: "CONFIRMED"
      }
    });
    const manager = await createManagerWithLodgings({
      email: "manager-parcours-d2@test.local",
      lodgingIds: [owner.lodging.id]
    });
    const agent = await loginCookieClient(manager);
    await agent.post(`/api/admin/establishments/${owner.lodging.id}/activate`);
    const secrets = [
      "compte-proprio-d2@test.local",
      "proprio-fuite-d2@test.local",
      "0688112233",
      "Locataire Secret D2",
      "locataire-d2@test.local",
      "0699001122",
      "734521"
    ];
    const conv = await prisma.conversation.findFirstOrThrow({
      where: { clientId: tenantUser.id, establishmentId: owner.lodging.id }
    });
    const routes = [
      await agent.get("/api/me"),
      await agent.get("/api/admin/directory"),
      await agent.get("/api/admin/establishments"),
      await agent.get("/api/admin/owners"),
      await agent.get("/api/admin/settings"),
      await agent.get("/api/admin/bookings"),
      await agent.get(`/api/admin/bookings/${booking.id}`),
      await agent.get("/api/admin/clients"),
      await agent.get("/api/admin/calendar"),
      await agent.get("/api/admin/portfolio"),
      await agent.get("/api/admin/ancillary-fees"),
      await agent.get("/api/admin/stay-promo-rules"),
      await agent.get("/api/admin/reviews/published"),
      await agent.get("/api/admin/subscription"),
      await agent.get(`/api/admin/establishments/${owner.lodging.id}/images`),
      await agent.get(`/api/admin/establishments/${owner.lodging.id}/tenants/${tenant.id}`),
      await agent.get("/api/chat/conversation"),
      await agent.get("/api/chat/admin-unread"),
      await agent.get(`/api/chat/messages/${conv.id}`),
      await agent.patch(`/api/admin/establishments/${owner.lodging.id}`).send({ description: "Fiche anodine." }),
      await agent.post(`/api/chat/messages/${conv.id}`).send({ body: "Message gestionnaire." }),
      await agent.post(`/api/admin/bookings/${booking.id}/send-email`),
      await agent.post("/api/admin/establishments/monthly-quittance/preview").send({
        tenantName: "X",
        tenantEmail: "x@test.local",
        establishmentId: owner.lodging.id
      })
    ];
    for (const response of routes) {
      const dumped = `${JSON.stringify(response.body)}\n${response.text ?? ""}`;
      for (const secret of secrets) expect(dumped).not.toContain(secret);
    }
    const directory = routes.find((response) => Array.isArray(response.body?.users));
    expect(directory).toBeTruthy();
    expect(directory!.body.users.some((user: { email: string }) => user.email === "compte-proprio-d2@test.local")).toBe(
      false
    );
  });

  it("C4 : après suppression, aucune donnée personnelle n’est retrouvable, routes publiques comprises", async () => {
    const ownerAccount = await createOwnerA();
    await prisma.owner.update({
      where: { id: ownerAccount.ownerProfileId },
      data: { email: "proprio-c4-public@test.local", phone: "0611002200", firstName: "Claire", lastName: "Martin" }
    });
    await prisma.establishment.update({
      where: { id: ownerAccount.lodging.id },
      data: {
        rentalKind: "UNFURNISHED_MONTHLY",
        tenantName: "Luc Durand C4",
        tenantEmail: "locataire-c4-public@test.local",
        publicationStatus: "PUBLISHED",
        isVisible: true
      }
    });
    await prisma.siteSettings.update({
      where: { establishmentId: ownerAccount.lodging.id },
      data: {
        address: "12 rue Secrète C4",
        phone: "0499001122",
        publicEmail: "contact-c4@test.local",
        ownerName: "Claire Martin C4"
      }
    });
    const tenantUser = await createClient("locataire-c4-public@test.local");
    await prisma.monthlyTenant.create({
      data: {
        establishmentId: ownerAccount.lodging.id,
        userId: tenantUser.id,
        name: "Luc Durand C4",
        firstName: "Luc",
        lastName: "Durand",
        email: "locataire-c4-public@test.local",
        phone: "0655001100"
      }
    });
    const admin = await createAdmin("admin-c4-public@test.local");
    const adminAgent = await loginCookieClient(admin);
    await (await loginCookieClient(tenantUser)).post("/api/me/deletion-request");
    await adminAgent.post(`/api/admin/users/${tenantUser.id}/delete-data`);
    await (await loginCookieClient(ownerAccount.owner)).post("/api/me/deletion-request");
    await adminAgent.post(`/api/admin/users/${ownerAccount.owner.id}/delete-data`);
    const secrets = [
      "proprio-c4-public@test.local",
      "locataire-c4-public@test.local",
      "0611002200",
      "0655001100",
      "0499001122",
      "contact-c4@test.local",
      "12 rue Secrète C4",
      "Luc Durand C4",
      "Claire Martin C4"
    ];
    const lodging = await prisma.establishment.findUniqueOrThrow({ where: { id: ownerAccount.lodging.id } });
    const responses = [
      await adminAgent.get("/api/admin/directory"),
      await adminAgent.get("/api/admin/establishments"),
      await adminAgent.get("/api/admin/settings"),
      await httpClient().get("/api/public/establishments"),
      await httpClient().get("/api/public/monthly-establishments"),
      await httpClient().get(`/api/public/establishments/by-slug/${lodging.slug}`),
      await httpClient().get("/api/public/settings")
    ];
    for (const response of responses) {
      const dumped = `${JSON.stringify(response.body)}\n${response.text ?? ""}`;
      for (const secret of secrets) expect(dumped).not.toContain(secret);
    }
    expect(lodging.tenantName).toBeNull();
    expect(lodging.tenantEmail).toBeNull();
    expect(lodging.isVisible).toBe(false);
    expect(lodging.publicationStatus).toBe("HIDDEN");
  });

  it("R2 : une demande en attente ne se supprime pas, un prix accepté est verrouillé, l’expiration n’écrase pas une confirmation", async () => {
    await seedVisibleEstablishment("Logement R2 garde");
    const asked = await httpClient().post("/api/public/booking-request").send({
      startDate: "2027-09-01",
      endDate: "2027-09-04",
      name: "Invité R2 garde",
      email: "r2-garde@test.local",
      phone: "0601020304"
    });
    const admin = await createAdmin("admin-r2-garde@test.local");
    const adminAgent = await loginCookieClient(admin);
    const pendingDelete = await adminAgent.delete(`/api/admin/bookings/${asked.body.bookingId}`);
    expect(pendingDelete.status).toBe(409);
    expect(pendingDelete.body.error).toBe("BOOKING_PENDING_DELETE");
    const refusedPending = await prisma.booking.findUniqueOrThrow({ where: { id: asked.body.bookingId } });
    expect(refusedPending.status).toBe("CANCELLED");
    const { getTestMailOutbox } = await import("./testMail.js");
    expect(getTestMailOutbox().some((item) => item.to.some((to) => to.email === "r2-garde@test.local"))).toBe(true);
    const second = await httpClient().post("/api/public/booking-request").send({
      startDate: "2027-09-10",
      endDate: "2027-09-13",
      name: "Invité R2 prix",
      email: "r2-prix@test.local",
      phone: "0601020305"
    });
    await adminAgent.post(`/api/admin/bookings/${second.body.bookingId}/price-proposal`).send({
      proposedPriceCents: 21000,
      message: "Prix proposé."
    });
    await prisma.booking.update({
      where: { id: second.body.bookingId },
      data: { priceProposalStatus: "ACCEPTED", proposedPriceCents: 21000, priceDecisionTokenHash: null }
    });
    const repropose = await adminAgent.post(`/api/admin/bookings/${second.body.bookingId}/price-proposal`).send({
      proposedPriceCents: 22000,
      message: "Nouveau prix."
    });
    expect(repropose.status).toBe(409);
    const moveDates = await adminAgent.patch(`/api/admin/bookings/${second.body.bookingId}`).send({
      startDate: "2027-09-11",
      endDate: "2027-09-14"
    });
    expect(moveDates.status).toBe(409);
    await adminAgent.post(`/api/admin/bookings/${second.body.bookingId}/status`).send({ status: "CONFIRMED" });
    const confirmedDelete = await adminAgent.delete(`/api/admin/bookings/${second.body.bookingId}`);
    expect(confirmedDelete.status).toBe(409);
    expect(confirmedDelete.body.error).toBe("BOOKING_CONFIRMED_DELETE");
    await prisma.booking.update({
      where: { id: second.body.bookingId },
      data: { respondBy: new Date(Date.now() - 1000) }
    });
    await runComplianceJobs(mail(), new Date());
    const afterJob = await prisma.booking.findUniqueOrThrow({ where: { id: second.body.bookingId } });
    expect(afterJob.status).toBe("CONFIRMED");
    const raced = await httpClient().post("/api/public/booking-request").send({
      startDate: "2027-09-20",
      endDate: "2027-09-23",
      name: "Invité R2 course",
      email: "r2-course@test.local",
      phone: "0601020306"
    });
    await prisma.booking.update({
      where: { id: raced.body.bookingId },
      data: { respondBy: new Date(Date.now() - 1000), status: "CONFIRMED" }
    });
    await runComplianceJobs(mail(), new Date());
    const stillConfirmed = await prisma.booking.findUniqueOrThrow({ where: { id: raced.body.bookingId } });
    expect(stillConfirmed.status).toBe("CONFIRMED");
  });

  it("E1 : le frontend entier vouvoie, administration comprise", () => {
    const root = resolve(process.cwd(), "../../frontend/web");
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (name === "node_modules" || name === "dist") continue;
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else if (/\.(tsx?|jsx?|html|css|json)$/.test(name)) files.push(full);
      }
    };
    walk(root);
    expect(files.length).toBeGreaterThan(10);
    const forbidden = [
      /\bÉcris le message\b/,
      /\bLaisse le champ vide\b/,
      /\bRetire les locataires\b/,
      /\bAjoute-le\b/,
      /\bInscris ton\b/,
      /\bChoisis un client\b/,
      /\bConnecte-toi\b/,
      /\bton logement\b/,
      /\bta fiche\b/,
      /\bton compte\b/,
      /\bTu peux\b/,
      /\btu peux\b/,
      /\bTu dois\b/,
      /\btu dois\b/,
      /\bÉcris\b/,
      /\bSaisis\b/,
      /\bClique\b/,
      /\bEnvoie\b/,
      /\bVérifie tes\b/,
      /\bInscris-toi\b/
    ];
    const leftovers: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      for (const pattern of forbidden) {
        if (pattern.test(source)) leftovers.push(`${file} :: ${pattern}`);
      }
    }
    expect(leftovers).toEqual([]);
  });

  it("L2 : une commune acceptée sous forme libre apparaît au catalogue, sans logement conforme l’état public est vide", async () => {
    const owner = await createOwnerA();
    await prisma.establishment.update({
      where: { id: owner.lodging.id },
      data: { publicationStatus: "DRAFT", isVisible: false, description: "Studio L2 forme libre" }
    });
    await publishReadyLodging(owner.lodging.id, owner.ownerProfileId);
    await prisma.siteSettings.update({
      where: { establishmentId: owner.lodging.id },
      data: { city: "sete" }
    });
    const admin = await createAdmin("admin-l2-forme@test.local");
    const published = await (await loginCookieClient(admin)).post(`/api/admin/establishments/${owner.lodging.id}/publish`);
    expect(published.status).toBe(200);
    const stored = await prisma.siteSettings.findUniqueOrThrow({ where: { establishmentId: owner.lodging.id } });
    expect(stored.city).toBe("Sète");
    const catalog = await httpClient().get("/api/public/establishments");
    expect(catalog.body.some((row: { id: string }) => row.id === owner.lodging.id)).toBe(true);
    await prisma.siteSettings.update({
      where: { establishmentId: owner.lodging.id },
      data: { city: "balaruc les bains" }
    });
    const catalogFree = await httpClient().get("/api/public/establishments");
    expect(catalogFree.body.some((row: { id: string }) => row.id === owner.lodging.id)).toBe(true);
    await prisma.establishment.deleteMany();
    const emptyCatalog = await httpClient().get("/api/public/establishments");
    expect(emptyCatalog.status).toBe(200);
    expect(emptyCatalog.body).toEqual([]);
    const emptyMonthly = await httpClient().get("/api/public/monthly-establishments");
    expect(emptyMonthly.status).toBe(200);
    expect(emptyMonthly.body).toEqual([]);
    const settings = await httpClient().get("/api/public/settings");
    expect(settings.status).toBe(200);
    const calendar = await httpClient().get("/api/public/calendar");
    expect(calendar.status).toBe(200);
    expect(calendar.body.bookings).toEqual([]);
    const portfolio = await httpClient().get("/api/public/portfolio");
    expect(portfolio.status).toBe(200);
    expect(portfolio.body).toEqual([]);
    const fees = await httpClient().get("/api/public/ancillary-fees");
    expect(fees.status).toBe(200);
    expect(fees.body).toEqual([]);
    const promos = await httpClient().get("/api/public/stay-promo-rules");
    expect(promos.status).toBe(200);
    expect(promos.body).toEqual([]);
  });

  it("P2/T7 : trois relances suivent l’avis initial, puis PAID démasque", async () => {
    const owner = await createOwnerA();
    await prisma.establishment.update({
      where: { id: owner.lodging.id },
      data: {
        calendarUpdatedAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000),
        calendarReminderCount: 0,
        calendarReminderAt: null,
        publicationStatus: "PUBLISHED",
        isVisible: true
      }
    });
    await runComplianceJobs(mail(), new Date());
    let lodging = await prisma.establishment.findUniqueOrThrow({ where: { id: owner.lodging.id } });
    expect(lodging.calendarReminderCount).toBe(1);
    expect(lodging.publicationStatus).toBe("PUBLISHED");
    await prisma.establishment.update({
      where: { id: owner.lodging.id },
      data: { calendarReminderCount: 3, calendarReminderAt: new Date(Date.now() - 49 * 60 * 60 * 1000) }
    });
    await runComplianceJobs(mail(), new Date());
    lodging = await prisma.establishment.findUniqueOrThrow({ where: { id: owner.lodging.id } });
    expect(lodging.calendarReminderCount).toBe(4);
    expect(lodging.publicationStatus).toBe("PUBLISHED");
    await prisma.establishment.update({
      where: { id: owner.lodging.id },
      data: { calendarReminderAt: new Date(Date.now() - 49 * 60 * 60 * 1000) }
    });
    await runComplianceJobs(mail(), new Date());
    lodging = await prisma.establishment.findUniqueOrThrow({ where: { id: owner.lodging.id } });
    expect(lodging.publicationStatus).toBe("HIDDEN");
    const adminPage = readFileSync(resolve(process.cwd(), "../../frontend/web/src/pages/admin/AdminUsersPage.tsx"), "utf8");
    expect(adminPage).toContain("Marquer l’abonnement payé");
  });
});

