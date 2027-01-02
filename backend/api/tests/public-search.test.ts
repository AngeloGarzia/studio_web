import { describe, expect, it } from "vitest";
import { prisma } from "../src/infra/db.js";
import { createAdmin, seedVisibleEstablishment } from "./factories.js";
import { httpClient, loginCookieClient } from "./http.js";

async function seedLodging(input: {
  name: string;
  slug: string;
  city?: string;
  maxGuests?: number;
  isVisible?: boolean;
}) {
  return prisma.establishment.create({
    data: {
      name: input.name,
      slug: input.slug,
      isVisible: input.isVisible ?? true,
      publicationStatus: (input.isVisible ?? true) ? "PUBLISHED" : "HIDDEN",
      calendarUpdatedAt: new Date(),
      maxGuests: input.maxGuests ?? 2,
      description: `Description ${input.name}`,
      settings: { create: { studioName: input.name, city: input.city ?? "Balaruc-les-Bains", equipments: [] } }
    }
  });
}

describe("recherche publique et fiches logement", () => {
  it("sans critères, la liste publique reste celle des logements visibles", async () => {
    const visible = await seedLodging({ name: "Visible", slug: "visible" });
    await seedLodging({ name: "Masqué", slug: "masque", isVisible: false });
    const res = await httpClient().get("/api/public/establishments");
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0]).toMatchObject({ id: visible.id, slug: "visible", maxGuests: 2 });
    expect(res.body[0]).not.toHaveProperty("tenantName");
    expect(res.body[0]).not.toHaveProperty("tenantEmail");
    expect(res.body[0]).not.toHaveProperty("monthlyRentCents");
  });

  it("filtre les dates : libre, occupé partiellement, bloc, PENDING non bloquant", async () => {
    const free = await seedLodging({ name: "Libre", slug: "libre" });
    const partial = await seedLodging({ name: "Partiel", slug: "partiel" });
    const blocked = await seedLodging({ name: "Bloqué", slug: "bloque" });
    const pending = await seedLodging({ name: "Demande", slug: "demande" });
    const guest = await prisma.user.create({
      data: {
        email: "guest-search@test.local",
        passwordHash: "unused-test-hash",
        role: "CLIENT",
        isGuest: true,
        profileName: "Guest"
      }
    });
    await prisma.booking.create({
      data: {
        establishmentId: partial.id,
        userId: guest.id,
        startDate: new Date("2027-07-10T00:00:00.000Z"),
        endDate: new Date("2027-07-12T00:00:00.000Z"),
        status: "CONFIRMED"
      }
    });
    await prisma.calendarBlock.create({
      data: {
        establishmentId: blocked.id,
        startDate: new Date("2027-07-11T00:00:00.000Z"),
        endDate: new Date("2027-07-13T00:00:00.000Z")
      }
    });
    await prisma.booking.create({
      data: {
        establishmentId: pending.id,
        userId: guest.id,
        startDate: new Date("2027-07-10T00:00:00.000Z"),
        endDate: new Date("2027-07-14T00:00:00.000Z"),
        status: "PENDING"
      }
    });

    const res = await httpClient().get("/api/public/establishments?arrival=2027-07-10&departure=2027-07-14");
    expect(res.status).toBe(200);
    const slugs = res.body.map((row: { slug: string }) => row.slug).sort();
    expect(slugs).toEqual(["demande", "libre"]);
    expect(slugs).not.toContain("partiel");
    expect(slugs).not.toContain("bloque");
    expect(free.slug).toBe("libre");
  });

  it("filtre les voyageurs selon la capacité", async () => {
    await seedLodging({ name: "Studio", slug: "studio", maxGuests: 2 });
    await seedLodging({ name: "Maison", slug: "maison", maxGuests: 4 });
    const res = await httpClient().get("/api/public/establishments?travelers=3");
    expect(res.status).toBe(200);
    expect(res.body.map((row: { slug: string }) => row.slug)).toEqual(["maison"]);
  });

  it("refuse une plage de dates invalide ou trop longue", async () => {
    await seedLodging({ name: "Libre", slug: "libre-dates" });
    expect((await httpClient().get("/api/public/establishments?arrival=2027-02-30&departure=2027-03-02")).status).toBe(400);
    expect((await httpClient().get("/api/public/establishments?arrival=2027-01-01&departure=2028-01-03")).status).toBe(400);
    expect((await httpClient().get("/api/public/establishments?arrival=2027-01-01&departure=2028-01-02")).status).toBe(200);
  });

  it("le slug est unique, stable après renommage, et le détail public ne fuit rien de privé", async () => {
    await seedVisibleEstablishment();
    const admin = await createAdmin("admin-slug@test.local");
    const agent = await loginCookieClient(admin);
    const created = await agent.post("/api/admin/establishments").send({ name: "Villa des Pins", rentalKind: "FURNISHED_TOURISM" });
    expect(created.status).toBe(201);
    const row = await prisma.establishment.findUniqueOrThrow({ where: { id: created.body.id } });
    expect(row.slug).toBe("villa-des-pins");
    expect(row.maxGuests).toBeNull();

    const renamed = await agent.patch(`/api/admin/establishments/${row.id}`).send({ name: "Villa Renommée", maxGuests: 3 });
    expect(renamed.status).toBe(200);
    const after = await prisma.establishment.findUniqueOrThrow({ where: { id: row.id } });
    expect(after.slug).toBe("villa-des-pins");
    expect(after.maxGuests).toBe(3);
    expect(after.name).toBe("Villa Renommée");
    expect(after.publicationStatus).toBe("DRAFT");
    expect((await httpClient().get("/api/public/establishments/by-slug/villa-des-pins")).status).toBe(404);
    await prisma.establishment.update({
      where: { id: row.id },
      data: { publicationStatus: "PUBLISHED", isVisible: true }
    });
    await prisma.siteSettings.update({
      where: { establishmentId: row.id },
      data: { city: "Balaruc-les-Bains" }
    });

    const detail = await httpClient().get("/api/public/establishments/by-slug/villa-des-pins");
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({ slug: "villa-des-pins", name: "Villa Renommée", maxGuests: 3 });
    expect(detail.body).not.toHaveProperty("tenantName");
    expect(detail.body).not.toHaveProperty("tenantEmail");
    expect(detail.body.owners).toBeUndefined();
  });

  it("un slug inconnu ou un logement masqué renvoie 404", async () => {
    await seedLodging({ name: "Caché", slug: "cache", isVisible: false });
    expect((await httpClient().get("/api/public/establishments/by-slug/inconnu")).status).toBe(404);
    expect((await httpClient().get("/api/public/establishments/by-slug/cache")).status).toBe(404);
    expect((await httpClient().get("/api/public/establishments/by-slug/inconnu")).body).toEqual({ error: "NOT_FOUND" });
  });

  it("le sitemap liste l’accueil, les infos pratiques et les logements visibles", async () => {
    await seedLodging({ name: "Visible", slug: "visible-map" });
    await seedLodging({ name: "Masqué", slug: "masque-map", isVisible: false });
    const sitemap = await httpClient().get("/sitemap.xml");
    expect(sitemap.status).toBe(200);
    expect(sitemap.text).toContain("https://www.balaruc.fr/");
    expect(sitemap.text).toContain("https://www.balaruc.fr/infos-pratiques");
    expect(sitemap.text).toContain("https://www.balaruc.fr/logement/visible-map");
    expect(sitemap.text).not.toContain("masque-map");
    const robots = await httpClient().get("/robots.txt");
    expect(robots.status).toBe(200);
    expect(robots.text).toContain("Sitemap: https://www.balaruc.fr/sitemap.xml");
  });
});
