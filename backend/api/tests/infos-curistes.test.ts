import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const infosSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/pages/InfosPratiquesPage.tsx"), "utf8");
const homeSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/pages/HomePage.tsx"), "utf8");
const appSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/App.tsx"), "utf8");
const cssSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/index.css"), "utf8");

describe("infos curistes et fiche logement", () => {
  it("renomme la page sans changer l’URL et habille le titre du logement", () => {
    expect(infosSource).toContain("Infos curistes");
    expect(infosSource).not.toContain("Infos pratiques");
    expect(appSource).toContain('path="/infos-pratiques"');
    expect(homeSource).toContain("Dévi, la mascotte");
    expect(homeSource).toContain("Réserver une période");
    expect(homeSource).toContain("sdg-lodging-hero");
    expect(cssSource).toContain(".sdg-lodging-hero");
  });
});
