import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const appSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/App.tsx"), "utf8");
const cssSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/index.css"), "utf8");

describe("en-tête public responsive", () => {
  it("affiche la navigation du mockup et conserve la barre mobile", () => {
    expect(appSource).toContain("sdg-site-header");
    expect(appSource).toContain("balaruc.fr");
    expect(appSource).not.toContain("Studio des Grenadiers");
    expect(appSource).toContain("Balaruc-les-Bains");
    expect(appSource).toContain("Accueil");
    expect(appSource).toContain("Nos logements");
    expect(appSource).toContain("Carte");
    expect(appSource).toContain("Infos curistes");
    expect(appSource).toContain("Se connecter");
    expect(appSource).toContain("Proposer mon bien");
    expect(appSource).toContain("Logements");
    expect(appSource).toContain("sdg-nav-bottom");
    expect(cssSource).toContain(".sdg-site-header");
    expect(cssSource).toMatch(/@media \(min-width: 768px\)[\s\S]*\.sdg-site-nav/);
  });
});
