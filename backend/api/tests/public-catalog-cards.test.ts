import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { prisma } from "../src/infra/db.js";
import { httpClient } from "./http.js";

const homeSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/pages/HomePage.tsx"), "utf8");
const i18nSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/lib/i18n.ts"), "utf8");
const cssSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/index.css"), "utf8");

describe("catalogue public des cartes", () => {
  it("expose surface, équipements et tarif d’appel sans données privées", async () => {
    const tourism = await prisma.establishment.create({
      data: {
        name: "Studio tourisme",
        slug: "studio-tourisme",
        rentalKind: "FURNISHED_TOURISM",
        isDefault: true,
        isVisible: true,
        publicationStatus: "PUBLISHED",
        monthlyRentCents: 120000,
        tenantName: "Locataire secret",
        tenantEmail: "secret@test.local",
        settings: {
          create: {
            studioName: "Studio tourisme",
            city: "Balaruc-les-Bains",
            surfaceM2: 28,
            equipments: ["Wifi", "  ", "Parking"]
          }
        },
        dayConfigs: {
          create: [
            { date: new Date("2026-01-10T00:00:00.000Z"), priceCents: 4000 },
            { date: new Date("2027-07-10T00:00:00.000Z"), priceCents: 9000 },
            { date: new Date("2027-07-11T00:00:00.000Z"), priceCents: 7000 }
          ]
        }
      }
    });

    const monthly = await prisma.establishment.create({
      data: {
        name: "Appartement au mois",
        slug: "appartement-au-mois",
        rentalKind: "UNFURNISHED_MONTHLY",
        isVisible: true,
        publicationStatus: "PUBLISHED",
        monthlyRentCents: 65000,
        monthlyChargesCents: 4000,
        settings: {
          create: {
            studioName: "Appartement au mois",
            city: "Balaruc-les-Bains",
            surfaceM2: 42,
            equipments: ["Cave"]
          }
        }
      }
    });

    await prisma.establishment.create({
      data: {
        name: "Sans tarif",
        slug: "sans-tarif",
        rentalKind: "FURNISHED_TOURISM",
        isVisible: true,
        publicationStatus: "PUBLISHED",
        settings: { create: { studioName: "Sans tarif", city: "Balaruc-les-Bains", equipments: [] } }
      }
    });

    await prisma.establishment.create({
      data: {
        name: "Masqué",
        slug: "masque",
        rentalKind: "FURNISHED_TOURISM",
        isVisible: false,
        publicationStatus: "HIDDEN",
        settings: { create: { studioName: "Masqué", surfaceM2: 99, equipments: ["Secret"] } },
        dayConfigs: { create: { date: new Date("2027-08-01T00:00:00.000Z"), priceCents: 1000 } }
      }
    });

    const res = await httpClient().get("/api/public/establishments");
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(2);

    const tourismCard = res.body.find((row: { id: string }) => row.id === tourism.id);
    expect(tourismCard).toMatchObject({
      name: "Studio tourisme",
      surfaceM2: 28,
      equipments: ["Wifi", "Parking"],
      priceFrom: { amountCents: 49000, period: "WEEK" }
    });
    expect(tourismCard).not.toHaveProperty("tenantName");
    expect(tourismCard).not.toHaveProperty("tenantEmail");
    expect(tourismCard).not.toHaveProperty("monthlyRentCents");
    expect(tourismCard).not.toHaveProperty("monthlyChargesCents");

    expect(res.body.some((row: { id: string }) => row.id === monthly.id)).toBe(false);
    const monthlyRes = await httpClient().get("/api/public/monthly-establishments");
    expect(monthlyRes.status).toBe(200);
    const monthlyCard = monthlyRes.body.find((row: { id: string }) => row.id === monthly.id);
    expect(monthlyCard).toMatchObject({
      name: "Appartement au mois",
      surfaceM2: 42,
      equipments: ["Cave"],
      priceFrom: { amountCents: 65000, period: "MONTH" }
    });
    expect(monthlyCard).not.toHaveProperty("monthlyChargesCents");

    const unpriced = res.body.find((row: { name: string }) => row.name === "Sans tarif");
    expect(unpriced.surfaceM2).toBeNull();
    expect(unpriced.equipments).toEqual([]);
    expect(unpriced.priceFrom).toBeNull();

    expect(res.body.some((row: { name: string }) => row.name === "Masqué")).toBe(false);
  });

  it("affiche le tarif d’appel sur les cartes d’accueil", () => {
    expect(homeSource).toContain('t("price.fromWeek"');
    expect(homeSource).toContain('t("price.month"');
    expect(i18nSource).toContain("€ / semaine");
    expect(i18nSource).toContain("€ / mois");
    expect(i18nSource).toContain("dès ");
    expect(homeSource).toContain("priceFrom");
    expect(cssSource).toContain(".sdg-listing-card__price");
    expect(cssSource).toContain(".sdg-listing-card__facts");
  });
});
