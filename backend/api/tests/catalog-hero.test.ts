import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const homeSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/pages/HomePage.tsx"), "utf8");
const cssSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/index.css"), "utf8");

describe("hero et catalogue public", () => {
  it("fusionne les deux mockups photo, conserve le carrousel 3D et la carte propriétaire", () => {
    expect(homeSource).toContain("Louez autrement.");
    expect(homeSource).toContain("Humainement.");
    expect(homeSource).toContain("0&nbsp;€ de frais");
    expect(homeSource).toContain("Contact direct");
    expect(homeSource).toContain("Relation humaine");
    expect(homeSource).toContain("Trouver un logement");
    expect(homeSource).toContain("Vous êtes locataire ?");
    expect(homeSource).toContain("Vous êtes propriétaire ?");
    expect(homeSource).toContain("Nos logements en vedette");
    expect(homeSource).toContain("RingCarousel");
    expect(homeSource).toContain("EstablishmentsMap");
    expect(homeSource).toContain("Votre Studio ici");
    expect(homeSource).toContain("Déposer mon annonce");
    expect(homeSource).toContain("Voir ce logement");
    expect(cssSource).toContain(".sdg-photo-hero");
    expect(cssSource).toContain("/hero-balaruc.jpg");
    expect(cssSource).toContain(".sdg-catalog-grid");
  });
});
