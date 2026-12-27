import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const homeSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/pages/HomePage.tsx"), "utf8");
const cssSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/index.css"), "utf8");

describe("landing fusionnée", () => {
  it("garde l’anneau 3D et ajoute confiance, carte et inscription", () => {
    expect(homeSource).toContain("RingCarousel");
    expect(homeSource).toContain("Explorez la région");
    expect(homeSource).toContain("Voir la carte");
    expect(homeSource).toContain("Une plateforme de confiance");
    expect(homeSource).toContain("Nous ne louons pas les biens");
    expect(homeSource).toContain("Nous n’encaissons pas d’argent");
    expect(homeSource).toContain("Créer un compte");
    expect(homeSource).toContain("/inscription");
    expect(cssSource).toContain(".sdg-path-card");
    expect(cssSource).toContain(".sdg-trust");
    expect(cssSource).toContain(".sdg-join");
  });
});
