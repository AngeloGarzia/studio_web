import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Route, Routes, useLocation } from "react-router-dom";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import { api } from "../src/lib/api";
import { saveCatalogSearch } from "../src/lib/catalogSearch";
import { detectLocale, persistLocale, t } from "../src/lib/i18n";
import { HomePage } from "../src/pages/HomePage";
import { LoginPage } from "../src/pages/LoginPage";
import { RegisterPage } from "../src/pages/RegisterPage";
import { renderApp } from "./render";

vi.mock("@fullcalendar/react", async () => {
  const R = await import("react");
  const Cal = R.forwardRef((props: { dayCellContent: (a: object) => unknown }, ref) => {
    R.useImperativeHandle(ref, () => ({ getApi: () => ({ select() {}, unselect() {} }) }));
    return (
      <div>
        {["2030-06-10", "2030-06-12"].map((d) => (
          <div key={d} data-day={d}>{props.dayCellContent({ date: new Date(`${d}T00:00:00`), dayNumberText: d.slice(8) }) as never}</div>
        ))}
      </div>
    );
  });
  return { default: Cal };
});

const ok = (name: string, value: unknown = { ok: true }) =>
  vi.spyOn(api as unknown as Record<string, () => Promise<unknown>>, name).mockResolvedValue(value);
const card = {
  id: "e1", slug: "villa", name: "Villa Azur", rentalKind: "FURNISHED_TOURISM", description: "Desc", summary: "Desc",
  city: "Sète", distanceThermesKm: null, coverUrl: null, ringImages: [], equipments: [], reviews: [], surfaceM2: null, maxGuests: null, minNights: 1, priceFrom: null
};

beforeEach(() => {
  vi.spyOn(api, "me").mockRejectedValue({ error: "UNAUTHORIZED" });
  ok("publicSettings", { studioName: "S", heroPoints: "", heroPointsEn: "", city: "Sète", equipments: [], socialLinks: [], minNights: 1 });
  ok("choosePublicEstablishment", { ok: true, establishmentId: "e1" });
  ok("publicPortfolio", []);
  ok("publicStayPromoRules", []);
  ok("publicEstablishments", [card]);
  ok("publicMonthlyEstablishments", []);
  ok("publicEstablishmentBySlug", card);
  vi.spyOn(api, "publicBookingPricingPreview").mockRejectedValue({ error: "X" });
  ok("publicCalendar", { bookings: [], blocks: [], dayConfigs: [10, 11].map((d) => ({ date: `2030-06-${d}T00:00:00.000Z`, priceCents: 5000 })) });
  vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", { status: 200 })));
});

function Where() {
  const l = useLocation();
  return <output data-testid="where">{l.pathname + l.search + l.hash}</output>;
}

describe("lot6 accessibilité", () => {
  it("calendrier : un séjour se choisit au clavier", async () => {
    const { container } = renderApp(<Routes><Route path="/logement/:slug" element={<HomePage />} /></Routes>, "/logement/villa");
    await waitFor(() => expect(container.querySelector(".sdg-home-calendar button")).not.toBeNull());
    fireEvent.click(container.querySelector(".sdg-home-calendar button")!);
    await waitFor(() => expect(api.publicStayPromoRules).toHaveBeenCalled());
    const day = (d: string) => within(container.querySelector(`[data-day="${d}"]`) as HTMLElement).getByRole("button");
    await waitFor(() => expect(day("2030-06-10").getAttribute("aria-label")).toContain("50"));
    expect(day("2030-06-10").tabIndex).toBe(0);
    fireEvent.keyDown(day("2030-06-10"), { key: "Enter" });
    fireEvent.keyDown(day("2030-06-12"), { key: " " });
    await waitFor(() => expect(container.querySelector("#sdg-demande-reservation")).not.toBeNull());
  });

  it("labels : chaque champ des formulaires publics a un libellé associé", () => {
    for (const page of [<LoginPage key="l" />, <RegisterPage key="r" />]) {
      const { container, unmount } = renderApp(page);
      for (const input of container.querySelectorAll("input")) expect(input.labels?.length).toBe(1);
      unmount();
    }
  });

  it("modale : le focus entre, reste piégé et revient au déclencheur", async () => {
    renderApp(<App />, "/connexion");
    const opener = await screen.findByText(t("login.forgot", "fr"));
    opener.focus();
    fireEvent.click(opener);
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    const items = [...dialog.querySelectorAll<HTMLElement>("input, button")];
    items[items.length - 1]!.focus();
    fireEvent.keyDown(document.activeElement!, { key: "Tab" });
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(document.activeElement!, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(items[items.length - 1]);
    opener.focus();
    expect(dialog.contains(document.activeElement)).toBe(true);
    fireEvent.click(within(dialog).getByText(t("login.close", "fr")));
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it("contrastes AA, cibles 44 px et champs à 16 px sur mobile", () => {
    const css = readFileSync(resolve(process.cwd(), "src/index.css"), "utf8");
    expect(css).not.toContain("bg-water-600 text-white");
    expect(css).not.toContain("#ea580c");
    expect(css).toMatch(/min-height: 44px/);
    expect(css).toMatch(/font-size: 16px/);
  });
});

describe("lot6 finitions", () => {
  it("E3 : la langue du navigateur est suivie tant qu’aucun choix n’est fait", () => {
    localStorage.clear();
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["de-DE", "en-US", "fr"]);
    expect(detectLocale()).toBe("en");
    persistLocale("fr");
    expect(detectLocale()).toBe("fr");
    localStorage.clear();
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["de-DE"]);
    expect(detectLocale()).toBe("fr");
  });

  it("E3 : les infobulles fixes sont traduites", () => {
    const read = (f: string) => readFileSync(resolve(process.cwd(), f), "utf8");
    expect(read("src/components/EstablishmentsMap.tsx")).not.toContain("Thermes de Balaruc");
    expect(read("src/App.tsx")).not.toContain('? "Attention — message client non lu"');
  });

  it("ancre mensuelle : sans logement au mois, la cible existe et l’explique", async () => {
    const { container } = renderApp(<HomePage />, "/#sdg-monthly-title");
    await waitFor(() => expect(container.querySelector("#sdg-monthly-title")).not.toBeNull());
    expect(container.textContent).toContain("Aucune location au mois");
  });

  it("ancre : conservée quand une recherche mémorisée est restaurée", async () => {
    saveCatalogSearch({ place: "", arrival: "2030-06-10", departure: "2030-06-12", travelers: "", pmr: false, nearThermes: false });
    renderApp(<><HomePage /><Where /></>, "/#sdg-monthly-title");
    await waitFor(() => expect(screen.getByTestId("where").textContent).toMatch(/arrival=.*#sdg-monthly-title$/));
  });

  it("connexion : retour à la page demandée, paramètres compris", async () => {
    renderApp(<><App /><Where /></>, "/mon-compte?x=1");
    const submit = await screen.findByRole("button", { name: t("login.submit", "fr") });
    fireEvent.change(document.querySelector("input[type=email]")!, { target: { value: "a@x.fr" } });
    fireEvent.change(document.querySelector("input[type=password]")!, { target: { value: "secret" } });
    ok("login");
    ok("me", { id: "u1", email: "a@x.fr", role: "CLIENT" });
    ok("myBookings", []);
    fireEvent.click(submit);
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/mon-compte?x=1"));
  });
});
