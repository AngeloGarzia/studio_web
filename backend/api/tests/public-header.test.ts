import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const appSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/App.tsx"), "utf8");
const i18nSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/lib/i18n.ts"), "utf8");
const cssSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/index.css"), "utf8");

describe("en-tête public responsive", () => {
  it("affiche quatre menus avec sous-menus et conserve la barre mobile", () => {
    expect(appSource).toContain("sdg-site-header");
    expect(appSource).toContain("balaruc.fr");
    expect(appSource).not.toContain("Studio des Grenadiers");
    expect(appSource).toContain("Balaruc-les-Bains");

    for (const key of ["nav.tenant", "nav.discover", "nav.owners", "nav.mySpace"]) {
      expect(appSource).toContain(`"${key}"`);
    }
    for (const label of ["Locataire", "Découvrir", "Propriétaires", "Mon espace"]) {
      expect(i18nSource).toContain(label);
    }
    for (const label of ["Tenants", "Discover", "Owners", "My account"]) {
      expect(i18nSource).toContain(label);
    }

    for (const key of [
      "nav.lodgings",
      "nav.mapLodgings",
      "home.monthlyTitle",
      "nav.how",
      "nav.discoverBalaruc",
      "nav.infos",
      "nav.practical",
      "nav.portfolio",
      "nav.propose",
      "nav.myProperties",
      "nav.rentalManagement",
      "nav.messages",
      "nav.bookings",
      "nav.account",
      "nav.loginShort",
      "nav.register",
      "nav.logout"
    ]) {
      expect(appSource).toContain(`"${key}"`);
    }
    for (const target of [
      '"sdg-catalog"',
      '"sdg-carte"',
      '"sdg-monthly-title"',
      '"comment-ca-marche"',
      '"/infos-pratiques"',
      '"/portfolio"',
      '"/admin/etablissements"',
      '"/admin/locataires"',
      '"/chat"',
      '"/mon-compte"',
      '"/connexion"',
      '"/inscription"'
    ]) {
      expect(appSource).toContain(target);
    }

    expect(appSource).toContain('className="sdg-site-propose"');
    expect(appSource).not.toContain('className="sdg-site-login"');

    expect(appSource).toContain("aria-haspopup");
    expect(appSource).toContain("aria-expanded");
    expect(appSource).toContain("aria-controls");
    expect(appSource).toContain('"Escape"');
    expect(appSource).toContain("pointerdown");
    expect(appSource).toContain("ArrowDown");
    expect(appSource).toContain("MobileMainMenu");
    expect(appSource).toContain("DesktopMainMenu");

    expect(appSource).toContain("isClient");
    expect(appSource).toContain("monthlyBackoffice");
    expect(appSource).toContain("isMonthlyBackofficeRole");

    expect(appSource).toContain("sdg-nav-bottom");
    expect(appSource).toContain('t("nav.lodgingsTab")');
    expect(appSource).toContain('t("nav.hello"');
    expect(appSource).toContain("sdg-site-greeting");

    expect(cssSource).toContain(".sdg-site-header");
    expect(cssSource).toContain(".sdg-main-menu-panel");
    expect(cssSource).toMatch(/\.sdg-site-nav-link-active \{[^}]*box-shadow: inset 0 -3px 0 #f59e0b/);
    expect(cssSource).toMatch(/@media \(min-width: 768px\)[\s\S]*\.sdg-site-nav/);
    expect(cssSource).toMatch(/\.sdg-site-nav \{[^}]*flex-wrap: nowrap/);
  });
});
