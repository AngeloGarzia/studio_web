import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const appSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/App.tsx"), "utf8");
const i18nSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/lib/i18n.ts"), "utf8");
const cssSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/index.css"), "utf8");

describe("en-tête public responsive", () => {
  it("affiche la navigation du mockup et conserve la barre mobile", () => {
    expect(appSource).toContain("sdg-site-header");
    expect(appSource).toContain("balaruc.fr");
    expect(appSource).not.toContain("Studio des Grenadiers");
    expect(appSource).toContain("Balaruc-les-Bains");
    expect(appSource).toContain('t("nav.home")');
    expect(appSource).toContain('t("nav.lodgings")');
    expect(appSource).toContain('t("nav.map")');
    expect(appSource).toContain('t("nav.infos")');
    expect(appSource).toContain('t("nav.login")');
    expect(appSource).toContain('t("nav.propose")');
    expect(appSource).toContain('t("nav.lodgingsTab")');
    expect(i18nSource).toContain("Accueil");
    expect(i18nSource).toContain("Nos logements");
    expect(i18nSource).toContain("Carte");
    expect(i18nSource).toContain("Infos curistes");
    expect(i18nSource).toContain("Se connecter");
    expect(i18nSource).toContain("Proposer mon bien");
    expect(i18nSource).toContain("Logements");
    expect(appSource).toContain("sdg-nav-bottom");
    expect(cssSource).toContain(".sdg-site-header");
    expect(cssSource).toMatch(/@media \(min-width: 768px\)[\s\S]*\.sdg-site-nav/);
  });
});
