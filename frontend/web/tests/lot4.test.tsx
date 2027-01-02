import { Route, Routes } from "react-router-dom";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/lib/api";
import { persistLocale, t } from "../src/lib/i18n";
import { EditEstablishmentModal } from "../src/components/EditEstablishmentModal";
import { ClientBookingsPage } from "../src/pages/ClientBookingsPage";
import { HomePage } from "../src/pages/HomePage";
import { PriceDecisionPage } from "../src/pages/PriceDecisionPage";
import { AdminEstablishmentsPage } from "../src/pages/admin/AdminEstablishmentsPage";
import { renderApp } from "./render";

vi.mock("@fullcalendar/react", async () => {
  const R = await import("react");
  const Cal = R.forwardRef((props: { dateClick: (a: { dateStr: string; date: Date }) => void }, ref) => {
    R.useImperativeHandle(ref, () => ({ getApi: () => ({ select() {}, unselect() {} }) }));
    return (
      <div>
        {["2030-06-10", "2030-06-12"].map((d) => (
          <button key={d} onClick={() => props.dateClick({ dateStr: d, date: new Date(`${d}T00:00:00`) })}>{d}</button>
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
  persistLocale("fr");
  vi.spyOn(api, "me").mockRejectedValue({ error: "UNAUTHORIZED" });
  ok("publicSettings", { studioName: "Ancien nom", heroPoints: "", heroPointsEn: "", city: "Sète", equipments: [], socialLinks: [], minNights: 1 });
  ok("choosePublicEstablishment", { ok: true, establishmentId: "e1" });
  ok("publicPortfolio", []);
  ok("publicStayPromoRules", []);
  ok("publicCalendar", { bookings: [], blocks: [], dayConfigs: [10, 11].map((d) => ({ date: `2030-06-${d}T00:00:00.000Z`, priceCents: 5040 })) });
  vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", { status: 200 })));
});

async function openLodging(extra: object = {}) {
  ok("publicEstablishmentBySlug", { ...card, ...extra });
  const view = renderApp(<Routes><Route path="/logement/:slug" element={<HomePage />} /></Routes>, "/logement/villa");
  await waitFor(() => expect(view.container.querySelector("h1")).not.toBeNull());
  return view.container;
}

describe("lot4 fiche et prix", () => {
  it("lot4.4 : le titre est le nom du logement et la fiche montre surface, capacité, PMR, enregistrement", async () => {
    const c = await openLodging({ surfaceM2: 42, maxGuests: 4, pmrAccessible: true, tourismRegistrationNumber: "3402300012345", depositCents: 77700, priceFrom: { amountCents: 5050, period: "NIGHT" } });
    expect(c.querySelector("h1")!.textContent).toBe("Villa Azur");
    for (const s of ["42 m²", "4 voyageurs", "PMR", "3402300012345", "50,50 € / nuit"]) expect(c.textContent).toContain(s);
    expect(c.textContent).toContain("777 €");
  });

  it("lot4.1 R5/R6/R10/L8/L9 : un champ vide est dit explicitement", async () => {
    const c = await openLodging();
    expect(c.textContent).toContain("Capacité d’accueil : non renseigné");
    expect(c.textContent).toContain("Animaux : non renseigné");
    expect(c.textContent).toContain("Arrivée : non renseigné");
    expect(c.textContent).toContain("Annulation : non renseigné");
    expect(c.textContent).toContain("Séjour minimum : 1 nuit");
  });

  it("lot4.2 T1/T2 : montants au centime et caution à la demande", async () => {
    ok("publicBookingPricingPreview", {
      nightsCount: 2, startKey: "2030-06-10", endKey: "2030-06-12", priceOnRequest: false, totalBeforePromoCents: 10080, totalPromoCents: 0,
      totalAfterDayPromosCents: 10080, stayPromo: null, totalStayPromoCents: 0, totalCents: 10080,
      nights: [{ day: "2030-06-10", priceCents: 5040, missingConfig: false }, { day: "2030-06-11", priceCents: 5040, missingConfig: false }],
      ancillaryFees: [{ id: "f", label: "Ménage", priceCents: 2040 }], ancillaryTotalCents: 2040, grandTotalCents: 12120, depositCents: 30000, depositReturnDays: 7
    });
    const c = await openLodging();
    fireEvent.click(c.querySelector(".sdg-home-calendar button")!);
    await waitFor(() => expect(api.publicStayPromoRules).toHaveBeenCalled());
    fireEvent.click(await screen.findByText("2030-06-10"));
    fireEvent.click(screen.getByText("2030-06-12"));
    await screen.findByText(/121,20/);
    const form = c.querySelector("#sdg-demande-reservation")!.textContent!;
    for (const s of ["100,80", "20,40", "50,40", "300 €", "7 jours"]) expect(form).toContain(s);
  });

  it("lot4.3/4.4 : cartes complètes, motif affiché, charges du mensuel", async () => {
    ok("publicEstablishments", [{ ...card, surfaceM2: 30, maxGuests: 3, pmrAccessible: true, minNights: 5, tourismRegistrationNumber: "REG123", stay: { bookable: false, reason: "MIN_NIGHTS", nights: 2, totalCents: null } }]);
    ok("publicMonthlyEstablishments", [{ ...card, id: "m", slug: "m", name: "T2", rentalKind: "UNFURNISHED_MONTHLY", surfaceM2: 45, priceFrom: { amountCents: 60000, period: "MONTH" }, monthlyChargesCents: 5000 }]);
    renderApp(<HomePage />);
    const a = (await screen.findByText("Villa Azur", { selector: "h3" })).closest("article")!.textContent!;
    for (const s of ["30 m²", "3 voyageurs", "PMR", "REG123", "5 nuits minimum"]) expect(a).toContain(s);
    const m = (await screen.findByText("T2", { selector: "h3" })).closest("article")!.textContent!;
    for (const s of ["600 €", "50 €", "45 m²", "Sète"]) expect(m).toContain(s);
  });
});

describe("lot4.5 décisions", () => {
  const route = "/decision?booking=b1&token=tokentokentokentoken";
  it("T5 : la page montre ce qui est accepté et renvoie ces valeurs", async () => {
    ok("publicDecisionDetails", { lodgingName: "Villa Azur", startDate: "2030-06-10", endDate: "2030-06-12", proposedPriceCents: 25050, initialPriceCents: 30000, ancillaryTotalCents: 4000, depositCents: null, expiresAt: null });
    const decide = ok("decidePublicBookingPrice");
    const { container } = renderApp(<PriceDecisionPage />, route);
    await screen.findByText(/Villa Azur/);
    for (const s of ["10/06/2030", "12/06/2030", "250,50", "300", "290,50"]) expect(container.textContent).toContain(s);
    fireEvent.click(screen.getByText(t("client.accept", "fr")));
    await waitFor(() => expect(decide).toHaveBeenCalledWith("b1", "tokentokentokentoken", true, { depositCents: null, ancillaryTotalCents: 4000, priceCents: 25050, startDate: "2030-06-10", endDate: "2030-06-12" }));
  });

  it("T5 : sans détail lisible, aucune acceptation possible", async () => {
    ok("publicDecisionDetails").mockRejectedValue({ error: "BOOKING_EXPIRED" });
    renderApp(<PriceDecisionPage />, route);
    await screen.findByRole("alert");
    expect(screen.queryByText(t("client.accept", "fr"))).toBeNull();
  });

  it("R9 : prolongation visible sur la page publique et dans l’espace client", async () => {
    const ext = { lodgingName: "Villa Azur", startDate: "2030-06-10", endDate: "2030-06-12", extensionStartDate: "2030-06-10", extensionEndDate: "2030-06-15", extensionPriceCents: 15000, agreedPriceCents: 20000, ancillaryTotalCents: 0, expiresAt: null };
    ok("publicDecisionDetails", ext);
    const page = renderApp(<PriceDecisionPage extension />, route);
    await screen.findByText(/Villa Azur/);
    for (const s of ["15/06/2030", "150", "350"]) expect(page.container.textContent).toContain(s);
    page.unmount();
    ok("myBookings", [{ ...ext, id: "b1", status: "CONFIRMED", notes: null, extensionStatus: "PENDING", startDate: "2030-06-10T00:00:00.000Z", endDate: "2030-06-12T00:00:00.000Z", extensionStartDate: "2030-06-10T00:00:00.000Z", extensionEndDate: "2030-06-15T00:00:00.000Z" }]);
    const decide = ok("decideBookingExtension");
    const { container } = renderApp(<ClientBookingsPage />);
    await screen.findAllByText(/Villa Azur/);
    expect(container.textContent).toContain("15/06/2030");
    expect(container.textContent).not.toContain("Ancien nom");
    fireEvent.click(screen.getByText(t("client.accept", "fr")));
    await waitFor(() => expect(decide).toHaveBeenCalledWith("b1", true, { depositCents: null, ancillaryTotalCents: 0, priceCents: 15000, startDate: "2030-06-10", endDate: "2030-06-15" }));
  });
});

describe("lot4 administration", () => {
  beforeEach(() => {
    ok("me", { id: "a1", email: "a@x.fr", role: "ADMIN" });
    ok("adminEstablishments", [{ id: "e1", name: "Villa", rentalKind: "FURNISHED_TOURISM", owners: [], tenants: [], active: true, isVisible: false, publicationStatus: "DRAFT" }]);
    ok("adminOwners", []);
    ok("adminPublishedReviews", []);
    ok("adminEstablishmentImages", []);
  });

  it("lot4.1 : enregistrer la fiche n’invente ni capacité ni règles", async () => {
    const save = ok("adminUpdateEstablishment");
    renderApp(<EditEstablishmentModal establishment={{ id: "e1", name: "V", rentalKind: "FURNISHED_TOURISM", address: null, city: "", description: "", coverMediaId: null, isVisible: false, maxGuests: null as never }} onClose={() => {}} onSaved={() => {}} />);
    fireEvent.click(screen.getByText("Enregistrer"));
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect((save.mock.calls[0] as unknown[])[1]).toMatchObject({ maxGuests: null, petsAllowed: null, smokingAllowed: null, partiesAllowed: null });
  });

  it("lot4.1 : publier avec des champs vides exige une confirmation", async () => {
    const pub = ok("adminPublishEstablishment").mockRejectedValueOnce({ error: "LISTING_FIELDS_EMPTY", message: "Champs non renseignés : capacité.", fields: ["capacity"] });
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    renderApp(<AdminEstablishmentsPage />);
    fireEvent.click(await screen.findByText("Publier"));
    expect((await screen.findByRole("alert")).textContent).toContain("capacité");
    expect(pub).toHaveBeenCalledTimes(1);
    pub.mockRejectedValueOnce({ error: "LISTING_FIELDS_EMPTY", message: "x", fields: ["capacity"] });
    fireEvent.click(screen.getByText("Publier"));
    await screen.findByText("Logement publié.");
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(pub).toHaveBeenLastCalledWith("e1", ["capacity"]);
  });

  it("lot4.6 : une suppression refusée propose l’archivage", async () => {
    ok("adminDeleteEstablishment").mockRejectedValue({ error: "ARCHIVE_REQUIRED", message: "Historique à conserver." });
    const archive = ok("adminArchiveEstablishment");
    vi.spyOn(window, "confirm").mockReturnValue(true);
    renderApp(<AdminEstablishmentsPage />);
    const row = (await screen.findByText("Villa")).closest("article")!;
    fireEvent.click(within(row).getByText("Supprimer"));
    await waitFor(() => expect(archive).toHaveBeenCalledWith("e1"));
    await screen.findByText("Logement archivé.");
  });
});
