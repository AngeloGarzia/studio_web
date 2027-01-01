import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const appSource = readFileSync(resolve(process.cwd(), "../../frontend/web/src/App.tsx"), "utf8");

const adminPages = [
  "AdminCalendarPage",
  "AdminPortfolioPage",
  "AdminSettingsPage",
  "AdminAccessLogsPage",
  "AdminQuittancePage",
  "AdminEstablishmentsPage",
  "AdminUsersPage",
  "AdminTenantsPage"
] as const;

describe("chargement différé des pages admin", () => {
  it("importe les pages /admin/* avec React.lazy et garde l’écran Chargement…", () => {
    expect(appSource).toContain("React.lazy");
    expect(appSource).toContain("React.Suspense");
    expect(appSource).toContain('className="sdg-hero">{t("loading")}');
    expect(appSource).toMatch(/import \{ HomePage \} from "\.\/pages\/HomePage"/);

    for (const page of adminPages) {
      expect(appSource).toContain(`import("./pages/admin/${page}")`);
      expect(appSource).not.toMatch(new RegExp(`import \\{ ${page} \\} from "\\./pages/admin/${page}"`));
    }
  });
});
