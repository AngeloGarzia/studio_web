import { Route, Routes } from "react-router-dom";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/lib/api";
import { persistLocale, t } from "../src/lib/i18n";
import { ChoosePasswordPage } from "../src/pages/ChoosePasswordPage";
import { ClientBookingsPage } from "../src/pages/ClientBookingsPage";
import { HomePage } from "../src/pages/HomePage";
import { AdminCompliancePanel } from "../src/pages/admin/AdminCompliancePanel";
import { AdminEstablishmentsPage } from "../src/pages/admin/AdminEstablishmentsPage";
import { AdminTenantsPage } from "../src/pages/admin/AdminTenantsPage";
import { renderApp } from "./render";

const ok = (name: string, value: unknown = { ok: true }) =>
  vi.spyOn(api as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>, name).mockResolvedValue(value);
const many = <T,>(n: number, f: (i: number) => T) => Array.from({ length: n }, (_, i) => f(i));
const card = {
  id: "e1", slug: "villa", name: "Villa Azur", rentalKind: "FURNISHED_TOURISM", description: "Desc", summary: "Desc",
  city: "Sète", distanceThermesKm: 0.3, coverUrl: null, ringImages: [], equipments: [], reviews: [], surfaceM2: null, maxGuests: 2, minNights: 1, priceFrom: null
};

beforeEach(() => {
  persistLocale("fr");
  vi.spyOn(api, "me").mockRejectedValue({ error: "UNAUTHORIZED" });
  ok("publicSettings", { studioName: "S", heroPoints: "", heroPointsEn: "", city: "Sète", equipments: [], socialLinks: [], minNights: 1 });
  ok("choosePublicEstablishment", { ok: true, establishmentId: "e1" });
  ok("publicPortfolio", []);
  ok("publicStayPromoRules", []);
  ok("publicCalendar", { bookings: [], blocks: [], dayConfigs: [] });
  vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", { status: 200 })));
});

async function openLodging(extra: object = {}) {
  ok("publicEstablishmentBySlug", { ...card, ...extra });
  const view = renderApp(<Routes><Route path="/logement/:slug" element={<HomePage />} /></Routes>, "/logement/villa");
  await waitFor(() => expect(view.container.querySelector("h1")).not.toBeNull());
  return view.container.textContent!;
}

describe("décisions", () => {
  it("T2 : caution affichée sur la fiche en français", async () => {
    const fr = await openLodging({ depositCents: 45050, depositReturnDays: 10 });
    expect(fr).toContain("Caution : 450,50 €");
    expect(fr).toContain("10 jours");
    expect(fr).toContain("0.3 km");
  });
  it("T2 : caution en anglais", async () => {
    persistLocale("en");
    const en = await openLodging({ depositCents: 45050, depositReturnDays: 10 });
    expect(en).toContain("Security deposit: €450.50");
    expect(en).toContain("10 days");
  });
  it("T2 : absence de caution dite explicitement", async () => {
    expect(await openLodging()).toContain(t("booking.noDeposit", "fr"));
  });

  it("P1 : l’admin voit les logements masqués et les échecs de stockage, le propriétaire est averti", async () => {
    ok("adminUnverifiedListings", [{ id: "e1", name: "Villa Cachée", owners: [{ id: "o1", firstName: "Ana", lastName: "Lopez", email: null, phone: "0601" }] }]);
    ok("adminStorageFailures", [{ id: "s1", key: "orphelin.jpg", lastError: "s3", createdAt: "2027-01-02T10:00:00Z" }]);
    const verify = ok("adminVerifyOwnerIdentity");
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const panel = renderApp(<AdminCompliancePanel />);
    await screen.findByText(/Villa Cachée/);
    await screen.findByText(/orphelin\.jpg/);
    fireEvent.click(screen.getByText("Valider l’identité"));
    await waitFor(() => expect(verify).toHaveBeenCalledWith("o1"));
    panel.unmount();
    ok("me", { id: "u1", email: "o@x.fr", role: "OWNER" });
    ok("adminEstablishments", [{ id: "e1", name: "Villa", rentalKind: "FURNISHED_TOURISM", owners: [], tenants: [], active: true, isVisible: false, publicationStatus: "HIDDEN", hiddenForIdentity: true }]);
    ok("adminOwners", []);
    renderApp(<AdminEstablishmentsPage />);
    await screen.findByText(/vérification de votre identité/);
  });
});

describe("activation et pagination", () => {
  it("le titulaire confirme ou corrige ses coordonnées à l’activation", async () => {
    ok("setupPasswordDetails", { confirmProfile: true, profileName: "Tiers X", phone: "0600" });
    const save = ok("setupPassword");
    const { container } = renderApp(<ChoosePasswordPage />, "/choisir-mot-de-passe?token=abc");
    fireEvent.change(await screen.findByDisplayValue("Tiers X"), { target: { value: "Vrai Nom" } });
    fireEvent.change(screen.getByDisplayValue("0600"), { target: { value: "" } });
    for (const input of container.querySelectorAll('input[type="password"]')) fireEvent.change(input, { target: { value: "Motdepasse123" } });
    fireEvent.click(screen.getByText(t("password.submit", "fr")));
    await waitFor(() => expect(save).toHaveBeenCalledWith("abc", "Motdepasse123", { profileName: "Vrai Nom", phone: "" }));
  });

  it("réservations client : la suite se charge à la demande", async () => {
    const b = (i: number) => ({ id: String(i), lodgingName: `L-${i}-`, status: "CANCELLED", startDate: "2030-01-01", endDate: "2030-01-02", notes: null });
    const load = ok("myBookings").mockImplementation(async (pages) => many(pages === 2 ? 101 : 100, b));
    renderApp(<ClientBookingsPage />);
    fireEvent.click(await screen.findByText(t("list.more", "fr")));
    await screen.findByText("L-100-");
    expect(load).toHaveBeenLastCalledWith(2);
    expect(screen.queryByText(t("list.more", "fr"))).toBeNull();
  });

  it("avis admin et annuaire : la suite se charge à la demande", async () => {
    const r = (i: number) => ({ id: String(i), rating: 5, body: `avis-${i}-`, establishment: { name: "V" }, author: { email: "a@x.fr" } });
    ok("adminPendingReviews").mockImplementation(async (pages) => many(pages === 2 ? 101 : 100, r));
    const panel = renderApp(<AdminCompliancePanel />);
    fireEvent.click(await screen.findByText("Afficher plus"));
    await screen.findByText("avis-100-");
    panel.unmount();
    const tn = (i: number) => ({ id: String(i), lastName: `N-${i}-`, firstName: "", establishmentName: "", email: "", phone: "", formerAddress: "", nationality: "", visaNumber: "" });
    ok("adminDirectory").mockImplementation(async (pages) => ({ owners: [], users: [], establishments: [], managers: [], tenants: many(pages === 2 ? 101 : 100, tn) }));
    renderApp(<AdminTenantsPage />);
    fireEvent.click(await screen.findByText("Afficher plus"));
    await screen.findByText("N-100-");
  });
});
