import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const homeSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/pages/HomePage.tsx"), "utf8");
const i18nSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/lib/i18n.ts"), "utf8");

describe("accueil connecté", () => {
  it("garde le visuel public de l’accueil pour un utilisateur connecté", () => {
    expect(homeSource).toContain('t("home.hero1")');
    expect(homeSource).toContain("sdg-photo-hero");
    expect(homeSource).toContain('t("home.tenantTitle")');
    expect(homeSource).toContain('t("home.featured")');
    expect(homeSource).toContain('t("home.seeLodging")');
    expect(i18nSource).toContain("Louez autrement.");
    expect(i18nSource).toContain("Vous êtes locataire ?");
    expect(i18nSource).toContain("Nos logements en vedette");
    expect(i18nSource).toContain("Voir ce logement");
    expect(homeSource).not.toContain("Mes établissements");
    expect(homeSource).not.toContain("Ouvrir cet établissement");
    expect(homeSource).not.toContain("managerPick");
    expect(homeSource).toContain("if (visitId === null)");
  });
});
