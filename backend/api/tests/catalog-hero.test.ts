import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const homeSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/pages/HomePage.tsx"), "utf8");
const cssSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/index.css"), "utf8");

describe("hero et catalogue public", () => {
  it("affiche le hero du mockup, conserve le carrousel 3D et ajoute la carte propriétaire", () => {
    expect(homeSource).toContain("Louez en direct à Balaruc-les-Bains");
    expect(homeSource).toContain("sans commission");
    expect(homeSource).toContain("0&nbsp;€ de frais de plateforme");
    expect(homeSource).toContain("Contact direct propriétaire");
    expect(homeSource).toContain("Vérifié localement");
    expect(homeSource).toContain("Studios & Logements disponibles");
    expect(homeSource).toContain("RingCarousel");
    expect(homeSource).toContain("EstablishmentsMap");
    expect(homeSource).toContain("Votre Studio ici");
    expect(homeSource).toContain("Déposer mon annonce");
    expect(homeSource).toContain("Voir ce logement");
    expect(cssSource).toContain(".sdg-catalog-hero");
    expect(cssSource).toContain(".sdg-catalog-grid");
  });
});
