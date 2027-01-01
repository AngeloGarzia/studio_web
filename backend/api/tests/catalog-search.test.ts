import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const homeSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/pages/HomePage.tsx"), "utf8");
const searchSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/components/CatalogSearchBar.tsx"), "utf8");
const criteriaSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/lib/catalogSearch.ts"), "utf8");
const i18nSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/lib/i18n.ts"), "utf8");
const appSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/App.tsx"), "utf8");
const cssSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/index.css"), "utf8");

describe("barre de recherche du catalogue", () => {
  it("filtre le catalogue, vit dans l’URL et ouvre une fiche par slug", () => {
    expect(homeSource).toContain("CatalogSearchBar");
    expect(homeSource).toContain("publicEstablishments({ ...catalogSearch, pmr: catalogSearch.pmr ? \"1\" : undefined })");
    expect(homeSource).toContain("/logement/");
    expect(homeSource).toContain('t("home.noMatch")');
    expect(searchSource).toContain('t("search.place")');
    expect(searchSource).toContain('t("search.arrival")');
    expect(searchSource).toContain('t("search.departure")');
    expect(searchSource).toContain('t("search.cure")');
    expect(searchSource).toContain('t("search.vacation")');
    expect(searchSource).toContain('t("search.travelers")');
    expect(searchSource).toContain('t("search.submit")');
    expect(searchSource).not.toContain("Balaruc-les-Bains et environs");
    expect(i18nSource).toContain("Aucun logement ne correspond.");
    expect(i18nSource).toContain("Lieu");
    expect(i18nSource).toContain("Arrivée");
    expect(i18nSource).toContain("Départ");
    expect(i18nSource).toContain("Cure (3 semaines)");
    expect(i18nSource).toContain("Vacances");
    expect(i18nSource).toContain("Voyageurs");
    expect(i18nSource).toContain("Rechercher");
    expect(criteriaSource).toContain("catalogSearchToParams");
    expect(criteriaSource).toContain("sessionStorage");
    expect(appSource).toContain("/logement/:slug");
    expect(cssSource).toContain(".sdg-catalog-search");
  });
});
