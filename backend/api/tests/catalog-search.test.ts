import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const homeSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/pages/HomePage.tsx"), "utf8");
const searchSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/components/CatalogSearchBar.tsx"), "utf8");
const criteriaSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/lib/catalogSearch.ts"), "utf8");
const cssSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/index.css"), "utf8");

describe("barre de recherche du catalogue", () => {
  it("affiche les critères fusionnés, mémorise la recherche et descend vers le catalogue", () => {
    expect(homeSource).toContain("CatalogSearchBar");
    expect(homeSource).toContain("sdg-catalog");
    expect(searchSource).toContain("Lieu");
    expect(searchSource).toContain("Balaruc-les-Bains et environs");
    expect(searchSource).toContain("Arrivée");
    expect(searchSource).toContain("Départ");
    expect(searchSource).toContain("Cure (3 semaines)");
    expect(searchSource).toContain("Vacances");
    expect(searchSource).toContain("Voyageurs");
    expect(searchSource).toContain("Rechercher");
    expect(criteriaSource).toContain("sdg_catalog_search");
    expect(criteriaSource).toContain("sessionStorage");
    expect(criteriaSource).toContain("travelers");
    expect(cssSource).toContain(".sdg-catalog-search");
    expect(cssSource).toMatch(/\.sdg-catalog-search[\s\S]*grid-template-columns:\s*1fr/);
    expect(cssSource).toMatch(/@media \(min-width: 768px\)[\s\S]*\.sdg-catalog-search/);
  });
});
