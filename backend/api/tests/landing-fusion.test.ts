import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const homeSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/pages/HomePage.tsx"), "utf8");
const i18nSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/lib/i18n.ts"), "utf8");
const cssSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/index.css"), "utf8");

describe("landing fusionnée", () => {
  it("garde l’anneau 3D et ajoute confiance, carte et inscription", () => {
    expect(homeSource).toContain("RingCarousel");
    expect(homeSource).toContain('t("home.exploreTitle")');
    expect(homeSource).toContain('t("home.seeMap")');
    expect(homeSource).toContain('t("home.trustTitle")');
    expect(homeSource).toContain('t("home.trust1")');
    expect(homeSource).toContain('t("home.trust2")');
    expect(homeSource).toContain('t("nav.createAccount")');
    expect(homeSource).toContain("/inscription");
    expect(i18nSource).toContain("Explorez la région");
    expect(i18nSource).toContain("Voir la carte");
    expect(i18nSource).toContain("Une plateforme de confiance");
    expect(i18nSource).toContain("Nous ne louons pas les biens");
    expect(i18nSource).toContain("Nous n’encaissons pas d’argent");
    expect(i18nSource).toContain("Créer un compte");
    expect(cssSource).toContain(".sdg-path-card");
    expect(cssSource).toContain(".sdg-trust");
    expect(cssSource).toContain(".sdg-join");
  });
});
