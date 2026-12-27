import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const homeSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/pages/HomePage.tsx"), "utf8");

describe("accueil connecté", () => {
  it("garde le visuel public de l’accueil pour un utilisateur connecté", () => {
    expect(homeSource).toContain("Louez autrement.");
    expect(homeSource).toContain("sdg-photo-hero");
    expect(homeSource).toContain("Vous êtes locataire ?");
    expect(homeSource).toContain("Nos logements en vedette");
    expect(homeSource).toContain("Voir ce logement");
    expect(homeSource).not.toContain("Mes établissements");
    expect(homeSource).not.toContain("Ouvrir cet établissement");
    expect(homeSource).not.toContain("managerPick");
    expect(homeSource).toContain("if (visitId === null)");
  });
});
