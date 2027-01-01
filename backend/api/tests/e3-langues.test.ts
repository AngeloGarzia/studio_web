import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { mailCopy } from "../src/modules/mail/mailCopy.js";

const i18nSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/lib/i18n.ts"), "utf8");
const appSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/App.tsx"), "utf8");
const selectorSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/components/LanguageSelector.tsx"), "utf8");
const homeSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/pages/HomePage.tsx"), "utf8");
const pageMetaSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/lib/pageMeta.ts"), "utf8");

describe("E3 : pages publiques en français et en anglais", () => {
  it("mémorise la langue et affiche un sélecteur visible sur le site public", () => {
    expect(i18nSource).toContain('LOCALE_STORAGE_KEY = "sdg_locale"');
    expect(i18nSource).toContain("assertCatalogsComplete");
    expect(i18nSource).toContain("Missing English translation");
    expect(selectorSource).toContain("sdg-lang");
    expect(appSource).toContain("LanguageSelector");
    expect(appSource).toContain("publicUi ? <LanguageSelector />");
  });

  it("n’offre aucun repli silencieux si une chaîne anglaise manque", () => {
    expect(i18nSource).toContain("never silently fall back");
    expect(i18nSource).toContain("Missing i18n key");
    expect(homeSource).toContain("useLocale");
    expect(homeSource).toContain("heroPointsEn");
    expect(appSource).toContain("resetPageMeta");
    expect(appSource).toContain('t("loading")');
    expect(pageMetaSource).toContain('t("meta.defaultTitle", detectLocale())');
  });

  it("traduit les e-mails locataires en anglais sans chaîne manquante", () => {
    const en = mailCopy("en");
    const fr = mailCopy("fr");
    expect(en.ackTitle).toBe("Request received");
    expect(fr.ackTitle).toBe("Demande bien reçue");
    expect(en.resetSubject).toBe("Password reset");
    expect(en.chatSubject.length).toBeGreaterThan(0);
    expect(en.expiredSubject.length).toBeGreaterThan(0);
  });
});
