import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const homeSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/pages/HomePage.tsx"), "utf8");
const appSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/App.tsx"), "utf8");
const i18nSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/lib/i18n.ts"), "utf8");
const cssSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/index.css"), "utf8");

describe("section comment ça marche", () => {
  it("ajoute les 3 temps du mockup et fait descendre le lien de navigation", () => {
    expect(homeSource).toContain('id="comment-ca-marche"');
    expect(homeSource).toContain('t("home.howTitle")');
    expect(homeSource).toContain('t("home.how1Title")');
    expect(homeSource).toContain('t("home.how2Title")');
    expect(homeSource).toContain('t("home.how3Title")');
    expect(homeSource).toContain('t("home.deposit")');
    expect(i18nSource).toContain("Comment ça marche");
    expect(i18nSource).toContain("Trouver un studio");
    expect(i18nSource).toContain("Discuter par messagerie");
    expect(i18nSource).toContain("Réserver au prix juste");
    expect(i18nSource).toContain("Déposer mon annonce");
    expect(appSource).toContain("comment-ca-marche");
    expect(appSource).toContain("catalogTick");
    expect(cssSource).toContain(".sdg-how");
    expect(cssSource).toMatch(/\.sdg-how[\s\S]*grid-template-columns:\s*1fr/);
  });
});
