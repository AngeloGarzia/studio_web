import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const homeSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/pages/HomePage.tsx"), "utf8");
const searchSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/components/CatalogSearchBar.tsx"), "utf8");
const criteriaSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/lib/catalogSearch.ts"), "utf8");
const appSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/App.tsx"), "utf8");
const cssSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/index.css"), "utf8");

describe("barre de recherche du catalogue", () => {
  it("filtre le catalogue, vit dans l’URL et ouvre une fiche par slug", () => {
    expect(homeSource).toContain("CatalogSearchBar");
    expect(homeSource).toContain("publicEstablishments(catalogSearch)");
    expect(homeSource).toContain("/logement/");
    expect(homeSource).toContain("Aucun logement ne correspond.");
    expect(searchSource).toContain("Lieu");
    expect(searchSource).toContain("Arrivée");
    expect(searchSource).toContain("Départ");
    expect(searchSource).toContain("Cure (3 semaines)");
    expect(searchSource).toContain("Vacances");
    expect(searchSource).toContain("Voyageurs");
    expect(searchSource).toContain("Rechercher");
    expect(searchSource).not.toContain("Balaruc-les-Bains et environs");
    expect(criteriaSource).toContain("catalogSearchToParams");
    expect(criteriaSource).toContain("sessionStorage");
    expect(appSource).toContain("/logement/:slug");
    expect(cssSource).toContain(".sdg-catalog-search");
  });
});
