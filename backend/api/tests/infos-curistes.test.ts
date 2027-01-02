import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const infosSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/pages/InfosPratiquesPage.tsx"), "utf8");
const homeSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/pages/HomePage.tsx"), "utf8");
const appSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/App.tsx"), "utf8");
const i18nSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/lib/i18n.ts"), "utf8");
const cssSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/index.css"), "utf8");

describe("infos curistes et fiche logement", () => {
  it("renomme la page sans changer l’URL et habille le titre du logement", () => {
    expect(infosSource).toContain('t("infos.title")');
    expect(infosSource).not.toContain("Infos pratiques");
    expect(i18nSource).toContain("Infos curistes");
    // Le menu (9f7d2f3) a une entrée « Infos pratiques » distincte ; la page garde son nom.
    expect(i18nSource).toContain('"infos.title": "Infos curistes"');
    expect(i18nSource).toContain('"nav.infos": "Infos curistes"');
    expect(i18nSource.replace('"nav.practical": "Infos pratiques"', "")).not.toContain("Infos pratiques");
    expect(appSource).toContain('path="/infos-pratiques"');
    expect(homeSource).toContain('t("lodging.mascot")');
    expect(homeSource).toContain('t("lodging.book")');
    expect(i18nSource).toContain("Dévi, la mascotte");
    expect(i18nSource).toContain("Réserver une période");
    expect(homeSource).toContain("sdg-lodging-hero");
    expect(cssSource).toContain(".sdg-lodging-hero");
  });
});
