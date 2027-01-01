import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const homeSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/pages/HomePage.tsx"), "utf8");
const i18nSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/lib/i18n.ts"), "utf8");
const cssSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/index.css"), "utf8");

describe("hero et catalogue public", () => {
  it("fusionne les deux mockups photo, conserve le carrousel 3D et la carte propriétaire", () => {
    expect(homeSource).toContain('t("home.hero1")');
    expect(homeSource).toContain('t("home.hero3")');
    expect(homeSource).toContain('t("home.point3Title")');
    expect(homeSource).toContain('t("home.point1Title")');
    expect(homeSource).toContain('t("home.point2Title")');
    expect(homeSource).toContain('t("home.find")');
    expect(homeSource).toContain('t("home.tenantTitle")');
    expect(homeSource).toContain('t("home.ownerTitle")');
    expect(homeSource).toContain('t("home.featured")');
    expect(homeSource).toContain("RingCarousel");
    expect(homeSource).toContain("EstablishmentsMap");
    expect(homeSource).toContain('t("home.ownerKicker")');
    expect(homeSource).toContain('t("home.deposit")');
    expect(homeSource).toContain('t("home.seeLodging")');
    expect(i18nSource).toContain("Louez autrement.");
    expect(i18nSource).toContain("Humainement.");
    expect(i18nSource).toContain("0 € de frais");
    expect(i18nSource).toContain("Contact direct");
    expect(i18nSource).toContain("Relation humaine");
    expect(i18nSource).toContain("Trouver un logement");
    expect(i18nSource).toContain("Vous êtes locataire ?");
    expect(i18nSource).toContain("Vous êtes propriétaire ?");
    expect(i18nSource).toContain("Nos logements en vedette");
    expect(i18nSource).toContain("Votre Studio ici");
    expect(i18nSource).toContain("Déposer mon annonce");
    expect(i18nSource).toContain("Voir ce logement");
    expect(cssSource).toContain(".sdg-photo-hero");
    expect(cssSource).toContain("/hero-balaruc.jpg");
    expect(cssSource).toContain(".sdg-catalog-grid");
  });
});
