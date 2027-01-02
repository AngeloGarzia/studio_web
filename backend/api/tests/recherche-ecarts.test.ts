import { verifiedRequest } from "./verifiedRequest.js";
import { describe, expect, it } from "vitest";
import { prisma } from "../src/infra/db.js";
import { cookieClient, httpClient } from "./http.js";

async function seedLodging(input: {
  name: string;
  slug: string;
  maxGuests?: number;
  address?: string;
  latitude?: number;
  longitude?: number;
}) {
  return prisma.establishment.create({
    data: {
      name: input.name,
      slug: input.slug,
      isVisible: true,
      publicationStatus: "PUBLISHED",
      calendarUpdatedAt: new Date(),
      maxGuests: input.maxGuests ?? 6,
      description: `Description ${input.name}`,
      settings: {
        create: {
          studioName: input.name,
          city: "Balaruc-les-Bains",
          address: input.address ?? null,
          latitude: input.latitude ?? null,
          longitude: input.longitude ?? null,
          equipments: []
        }
      }
    }
  });
}

async function seedGuest(email: string) {
  return prisma.user.create({
    data: { email, passwordHash: "unused-test-hash", role: "CLIENT", isGuest: true, profileName: "Guest" }
  });
}

describe("écarts recherche et pages logement (2 janvier 2027)", () => {
  it("PENDING non bloquante : recherche, calendrier public et seconde demande restent ouverts, CONFIRMED exclut", async () => {
    const lodging = await seedLodging({ name: "Demande libre", slug: "demande-libre" });
    const guest = await seedGuest("pending-search@test.local");
    const pending = await prisma.booking.create({
      data: {
        establishmentId: lodging.id,
        userId: guest.id,
        startDate: new Date("2027-08-10T00:00:00.000Z"),
        endDate: new Date("2027-08-14T00:00:00.000Z"),
        status: "PENDING",
        respondBy: new Date(Date.now() + 24 * 3600_000)
      }
    });

    const search = await httpClient().get("/api/public/establishments?arrival=2027-08-10&departure=2027-08-14");
    expect(search.status).toBe(200);
    expect(search.body.map((row: { slug: string }) => row.slug)).toContain("demande-libre");

    const agent = cookieClient();
    expect((await agent.post(`/api/public/establishments/${lodging.id}/choose`)).status).toBe(200);
    const calendar = await agent.get("/api/public/calendar?from=2027-08-01&to=2027-08-31");
    expect(calendar.status).toBe(200);
    expect(calendar.body.bookings).toEqual([]);

    const second = await verifiedRequest({
      name: "Seconde Demande",
      email: "seconde-demande@test.local",
      phone: "0600000000",
      startDate: "2027-08-10",
      endDate: "2027-08-14",
      guestCount: 2
    }, agent);
    expect(second.status).toBe(200);

    await prisma.booking.update({ where: { id: pending.id }, data: { status: "CONFIRMED" } });
    const afterConfirm = await httpClient().get("/api/public/establishments?arrival=2027-08-10&departure=2027-08-14");
    expect(afterConfirm.body.map((row: { slug: string }) => row.slug)).not.toContain("demande-libre");
    const calendarAfter = await agent.get("/api/public/calendar?from=2027-08-01&to=2027-08-31");
    expect(calendarAfter.body.bookings).toHaveLength(1);
  });

  it("adresse exacte et GPS précis absents des réponses publiques, distance aux thermes affichée", async () => {
    const secretAddress = "12 rue des Secrets, 34540 Balaruc-les-Bains";
    const lodging = await seedLodging({
      name: "Adresse secrète",
      slug: "adresse-secrete",
      address: secretAddress,
      latitude: 43.441234,
      longitude: 3.677891
    });

    const list = await httpClient().get("/api/public/establishments");
    expect(list.status).toBe(200);
    const card = list.body.find((row: { slug: string }) => row.slug === "adresse-secrete");
    expect(card).toBeTruthy();
    expect(card).not.toHaveProperty("address");
    expect(card).not.toHaveProperty("latitude");
    expect(card).not.toHaveProperty("longitude");
    expect(JSON.stringify(list.body)).not.toContain(secretAddress);
    expect(JSON.stringify(list.body)).not.toContain("43.441234");
    expect(card.city).toBe("Balaruc-les-Bains");
    expect(typeof card.distanceThermesKm).toBe("number");
    expect(card.distanceThermesKm).toBeGreaterThan(0);
    expect(card.distanceThermesKm).toBeLessThan(2);

    const detail = await httpClient().get("/api/public/establishments/by-slug/adresse-secrete");
    expect(detail.status).toBe(200);
    expect(detail.body).not.toHaveProperty("address");
    expect(detail.body).not.toHaveProperty("latitude");
    expect(detail.body).not.toHaveProperty("longitude");
    expect(JSON.stringify(detail.body)).not.toContain(secretAddress);

    const agent = cookieClient();
    await agent.post(`/api/public/establishments/${lodging.id}/choose`);
    const settings = await agent.get("/api/public/settings");
    expect(settings.status).toBe(200);
    expect(JSON.stringify(settings.body)).not.toContain(secretAddress);
    expect(settings.body.address ?? null).toBeNull();
  });

  it("tri proximité thermes : le plus proche d'abord, sans coordonnées exposées", async () => {
    await seedLodging({ name: "Loin", slug: "loin-thermes", latitude: 43.5, longitude: 3.7 });
    await seedLodging({ name: "Près", slug: "pres-thermes", latitude: 43.437, longitude: 3.676 });
    const res = await httpClient().get("/api/public/establishments?nearThermes=1");
    expect(res.status).toBe(200);
    const slugs = res.body.map((row: { slug: string }) => row.slug);
    expect(slugs.indexOf("pres-thermes")).toBeLessThan(slugs.indexOf("loin-thermes"));
  });

  it("voyageurs au-delà de 4 : le filtre accepte la capacité réelle", async () => {
    await seedLodging({ name: "Petit", slug: "petit-4", maxGuests: 4 });
    await seedLodging({ name: "Grand", slug: "grand-8", maxGuests: 8 });
    const res = await httpClient().get("/api/public/establishments?travelers=6");
    expect(res.status).toBe(200);
    expect(res.body.map((row: { slug: string }) => row.slug)).toEqual(["grand-8"]);
  });

  it("type de séjour cure/vacances retiré : aucun filtre fictif dans l'API", async () => {
    await seedLodging({ name: "Sans filtre", slug: "sans-filtre" });
    const res = await httpClient().get("/api/public/establishments?stayKind=CURE");
    // Paramètre inconnu ignoré ou refusé, mais jamais un filtrage fictif silencieux :
    // le logement reste visible si la requête est acceptée.
    if (res.status === 200) {
      expect(res.body.map((row: { slug: string }) => row.slug)).toContain("sans-filtre");
    } else {
      expect(res.status).toBe(400);
    }
  });
});
