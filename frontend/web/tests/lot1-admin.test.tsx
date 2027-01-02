import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/lib/api";
import { AdminSettingsPage } from "../src/pages/admin/AdminSettingsPage";
import { AdminCalendarPage } from "../src/pages/admin/AdminCalendarPage";
import { AdminCompliancePanel } from "../src/pages/admin/AdminCompliancePanel";
import { AdminPortfolioPage } from "../src/pages/admin/AdminPortfolioPage";
import { AdminEstablishmentsPage } from "../src/pages/admin/AdminEstablishmentsPage";
import { renderApp } from "./render";

vi.mock("@fullcalendar/react", async () => {
  const R = await import("react");
  const Cal = R.forwardRef((props: { events: Array<{ id: string; backgroundColor?: string }> }, ref) => {
    R.useImperativeHandle(ref, () => ({ getApi: () => ({ select() {}, unselect() {} }) }));
    return (
      <div>
        {props.events.map((e) => (
          <i key={e.id} data-testid={e.id} data-color={e.backgroundColor} />
        ))}
      </div>
    );
  });
  return { default: Cal };
});

const ok = (name: keyof typeof api, value: unknown = { ok: true }) =>
  vi.spyOn(api, name).mockResolvedValue(value as never) as unknown as ReturnType<typeof vi.fn>;
const ko = (name: keyof typeof api, err: unknown = { error: "BOOM" }) =>
  vi.spyOn(api, name).mockRejectedValue(err) as unknown as ReturnType<typeof vi.fn>;
const confirmWith = (v: boolean) => vi.spyOn(window, "confirm").mockReturnValue(v);

beforeEach(() => {
  ok("me", { id: "a1", email: "a@x.fr", role: "ADMIN" });
  vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", { status: 200 })));
});

describe("lot1.4 réglages admin", () => {
  beforeEach(() => {
    ok("adminAncillaryFees", []);
    ok("adminEstablishments", []);
    ok("adminOwners", []);
  });

  it("échec de chargement : message clair et sauvegarde refusée, même en forçant le clic", async () => {
    ko("adminGetSettings");
    const save = ok("adminSaveSettings");
    renderApp(<AdminSettingsPage />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/n’ont pas pu être chargés/);
    const btn = screen.getByText("Enregistrer") as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    const key = Object.keys(btn).find((k) => k.startsWith("__reactProps"))!;
    (btn as unknown as Record<string, { onClick: () => void }>)[key]!.onClick();
    await new Promise((r) => setTimeout(r, 10));
    expect(save).not.toHaveBeenCalled();
  });

  it("sauvegarde refusée pendant le chargement, autorisée après un rechargement réussi", async () => {
    const get = ko("adminGetSettings");
    const save = ok("adminSaveSettings");
    renderApp(<AdminSettingsPage />);
    expect((screen.getByText("Enregistrer") as HTMLButtonElement).disabled).toBe(true);
    get.mockResolvedValue({ studioName: "Villa", heroPoints: "", heroPointsEn: "", equipments: [], socialLinks: [], minNights: 2 });
    fireEvent.click(await screen.findByText("Réessayer"));
    await waitFor(() => expect((screen.getByText("Enregistrer") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByText("Enregistrer"));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ studioName: "Villa" })));
  });
});

describe("lot1.5 calendrier admin", () => {
  const row = (id: string, status: string, extra = {}) => ({
    id, status, startDate: "2030-06-10T00:00:00.000Z", endDate: "2030-06-12T00:00:00.000Z", notes: null, equipment: null,
    user: { email: `${id}@x.fr`, profileName: `Client ${id}`, phone: null }, ...extra
  });
  const open = async (rows: unknown[]) => {
    ok("adminCalendar", { bookings: [], blocks: [], dayConfigs: [] });
    ok("adminBookings", rows);
    ok("adminStayPromoRules", []);
    renderApp(<AdminCalendarPage />);
    await screen.findAllByText(/Client /);
  };
  const actions = (id: string) =>
    within(screen.getByText(`Client ${id}`).closest("tr")!).getAllByRole("button").map((b) => b.textContent?.trim());
  const cell = (id: string) => screen.getByText(`Client ${id}`).closest("tr")!.textContent;

  it("libellés français et couleurs distinctes par statut réel", async () => {
    await open([row("p", "PENDING"), row("c", "CONFIRMED"), row("x", "CANCELLED"), row("e", "EXPIRED")]);
    expect(cell("p")).toContain("En attente");
    expect(cell("c")).toContain("Confirmée");
    expect(cell("x")).toContain("Annulée");
    expect(cell("e")).toContain("Expirée");
    const colors = ["p", "c", "x", "e"].map((id) => screen.getByTestId(`b:${id}`).getAttribute("data-color"));
    expect(new Set(colors).size).toBe(4);
    expect(document.querySelector("tbody")!.textContent).not.toMatch(/PENDING|CONFIRMED|CANCELLED|EXPIRED/);
  });

  it("R2 : seules les transitions permises par la machine à états sont proposées", async () => {
    await open([
      row("p", "PENDING"),
      row("c", "CONFIRMED"),
      row("x", "CANCELLED"),
      row("xc", "CANCELLED", { everConfirmedAt: "2027-01-01T00:00:00Z" }),
      row("e", "EXPIRED"),
      row("late", "PENDING", { respondBy: "2020-01-01T00:00:00Z" }),
      row("acc", "PENDING", { priceProposalStatus: "ACCEPTED" })
    ]);
    expect(actions("p")).toEqual(["Confirmer", "Proposer", "Ajuster le prix", "Annuler", "Envoyer mail"]);
    expect(actions("c")).toEqual(["Annuler", "Envoyer mail"]);
    expect(actions("x")).toEqual(["Supprimer", "Envoyer mail"]);
    expect(actions("xc")).toEqual(["Envoyer mail"]);
    expect(actions("e")).toEqual(["Supprimer", "Envoyer mail"]);
    expect(actions("late")).toEqual(["Envoyer mail"]);
    expect(cell("late")).toContain("Expirée");
    expect(actions("acc")).toEqual(["Confirmer", "Annuler", "Envoyer mail"]);
  });

  it("annuler demande confirmation", async () => {
    const set = ok("adminSetBookingStatus");
    await open([row("c", "CONFIRMED")]);
    confirmWith(false);
    fireEvent.click(screen.getByText("Annuler"));
    expect(set).not.toHaveBeenCalled();
  });
});

describe("lot1.6 retours des actions admin", () => {
  const compliance = () => {
    ok("adminPendingReviews", [{ id: "r1", rating: 4, body: "Bien", establishment: { name: "V" }, author: { email: "r@x.fr" } }]);
    ok("adminListingReports", [{ id: "l1", reason: "Faux", ownerContactedAt: "2027-01-01", establishment: { name: "V" } }]);
    ok("adminUserReports", [{ id: "u1", reason: "Abus", reported: { id: "u9", email: "u@x.fr", profileName: null, blockedAt: null } }]);
    ok("adminDeletionRequests", [{ id: "d1", email: "d@x.fr", profileName: null }]);
    renderApp(<AdminCompliancePanel />);
  };

  it("modération : erreur affichée puis succès sobre", async () => {
    compliance();
    const mod = ko("adminModerateReview");
    fireEvent.click(await screen.findByText("Publier"));
    expect((await screen.findByRole("alert")).textContent).toMatch(/n’a pas abouti/);
    mod.mockResolvedValue({ ok: true });
    fireEvent.click(screen.getByText("Publier"));
    expect((await screen.findByRole("status")).textContent).toBe("Avis publié.");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("modération : actions irréversibles soumises à confirmation", async () => {
    compliance();
    const spies = [ko("adminModerateReview"), ko("adminHideReportedListing"), ko("adminBlockUser"), ko("adminCompleteDeletion")];
    const labels = ["Refuser", "Masquer l’annonce", "Bloquer le compte", "Anonymiser le compte"];
    await screen.findByText("Refuser");
    confirmWith(false);
    for (const l of labels) fireEvent.click(screen.getByText(l));
    for (const s of spies) expect(s).not.toHaveBeenCalled();
    confirmWith(true);
    for (const [i, l] of labels.entries()) {
      fireEvent.click(screen.getByText(l));
      await waitFor(() => expect(spies[i]).toHaveBeenCalled());
      await screen.findByRole("alert");
    }
  });

  it("portfolio : erreur de publication et suppression confirmée", async () => {
    ok("adminPortfolio", [{ id: "m1", type: "image", title: "Photo", isPublished: false }]);
    ko("adminUpdateMedia");
    const del = ok("adminDeleteMedia");
    renderApp(<AdminPortfolioPage />);
    fireEvent.click(await screen.findByText("Non"));
    await screen.findByRole("alert");
    confirmWith(false);
    fireEvent.click(screen.getByText("Supprimer"));
    expect(del).not.toHaveBeenCalled();
    confirmWith(true);
    fireEvent.click(screen.getByText("Supprimer"));
    expect((await screen.findByRole("status")).textContent).toBe("Média supprimé.");
  });

  it("publication : refus expliqué, succès affiché, retrait confirmé", async () => {
    ok("adminEstablishments", [{ id: "e1", name: "Villa", rentalKind: "FURNISHED_TOURISM", owners: [], tenants: [], active: true, isVisible: false, publicationStatus: "DRAFT" }]);
    ok("adminOwners", []);
    ok("adminPublishedReviews", []);
    const pub = ko("adminPublishEstablishment", { error: "LISTING_INCOMPLETE" });
    const wd = ok("adminApproveWithdrawal");
    renderApp(<AdminEstablishmentsPage />);
    fireEvent.click(await screen.findByText("Publier"));
    expect((await screen.findByRole("alert")).textContent).toMatch(/photo/);
    pub.mockResolvedValue({ ok: true });
    fireEvent.click(screen.getByText("Publier"));
    expect((await screen.findByRole("status")).textContent).toBe("Logement publié.");
    confirmWith(false);
    fireEvent.click(screen.getByText("Valider le retrait"));
    expect(wd).not.toHaveBeenCalled();
  });
});
