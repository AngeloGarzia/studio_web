import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const homeSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/pages/HomePage.tsx"), "utf8");
const appSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/App.tsx"), "utf8");
const cssSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/index.css"), "utf8");

describe("section comment ça marche", () => {
  it("ajoute les 3 temps du mockup et fait descendre le lien de navigation", () => {
    expect(homeSource).toContain('id="comment-ca-marche"');
    expect(homeSource).toContain("Comment ça marche");
    expect(homeSource).toContain("Trouver un studio");
    expect(homeSource).toContain("Discuter par messagerie");
    expect(homeSource).toContain("Réserver au prix juste");
    expect(homeSource).toContain("Déposer mon annonce");
    expect(appSource).toContain("comment-ca-marche");
    expect(appSource).toContain("catalogTick");
    expect(cssSource).toContain(".sdg-how");
    expect(cssSource).toMatch(/\.sdg-how[\s\S]*grid-template-columns:\s*1fr/);
  });
});
