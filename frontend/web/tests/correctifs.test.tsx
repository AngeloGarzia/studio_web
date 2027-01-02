import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { api } from "../src/lib/api";
import { persistLocale, t } from "../src/lib/i18n";
import { EditEstablishmentModal } from "../src/components/EditEstablishmentModal";
import { EstablishmentsMap } from "../src/components/EstablishmentsMap";
import { IcalPanel } from "../src/components/IcalPanel";
import { expectedProposal } from "../src/components/ProposalDetails";
import { ChoosePasswordPage } from "../src/pages/ChoosePasswordPage";
import { RegisterPage } from "../src/pages/RegisterPage";
import { AdminCalendarPage } from "../src/pages/admin/AdminCalendarPage";
import { AdminCompliancePanel } from "../src/pages/admin/AdminCompliancePanel";
import { AdminEstablishmentsPage } from "../src/pages/admin/AdminEstablishmentsPage";
import { AdminQuittancePage } from "../src/pages/admin/AdminQuittancePage";
import { AdminSettingsPage } from "../src/pages/admin/AdminSettingsPage";
import { AdminTenantsPage } from "../src/pages/admin/AdminTenantsPage";
import { AdminUsersPage } from "../src/pages/admin/AdminUsersPage";
import { renderApp } from "./render";

vi.mock("@fullcalendar/react", async () => {
  const R = await import("react");
  const Cal = R.forwardRef((_p, ref) => {
    R.useImperativeHandle(ref, () => ({ getApi: () => ({ select() {}, unselect() {} }) }));
    return <div />;
  });
  return { default: Cal };
});

const anyApi = api as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
const ok = (name: string, value: unknown = { ok: true }) => {
  if (!anyApi[name]) anyApi[name] = async () => value;
  return vi.spyOn(anyApi, name).mockResolvedValue(value);
};
const many = <T,>(n: number, f: (i: number) => T) => Array.from({ length: n }, (_, i) => f(i));
const est = { id: "e1", name: "Villa", rentalKind: "FURNISHED_TOURISM", owners: [], tenants: [], active: true, isVisible: true, publicationStatus: "PUBLISHED", city: "Sète" };
const dir = (extra = {}) => ({ owners: [], tenants: [], users: [], establishments: [], managers: [], ...extra });
const booking = (i: number, name = `Client ${i}`) => ({ id: String(i), status: "CONFIRMED", startDate: "2025-06-10T00:00:00.000Z", endDate: "2025-06-12T00:00:00.000Z", notes: null, equipment: null, user: { email: `${i}@x.fr`, profileName: name, phone: null } });
const settings = { studioName: "Villa", heroPoints: "", heroPointsEn: "", equipments: [], socialLinks: [], minNights: 2 };

beforeEach(() => {
  persistLocale("fr");
  ok("me", { id: "a1", email: "a@x.fr", role: "ADMIN" });
  vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", { status: 200 })));
  vi.spyOn(window, "confirm").mockReturnValue(true);
  ok("adminEstablishments", [est]);
  ok("adminOwners", []);
  ok("adminEstablishmentImages", []);
});

it("1 : une erreur du panneau d’e-mails est affichée et peut être réessayée", async () => {
  const load = ok("adminMailFailures").mockRejectedValueOnce({ error: "BOOM" });
  load.mockResolvedValue([{ id: "m", label: "x", toEmail: "", subject: "Quittance", status: "PENDING", attempts: 1, lastError: "MAIL_DISABLED", createdAt: "2027-01-02T10:00:00Z" }]);
  renderApp(<AdminCompliancePanel />);
  await screen.findByText(/e-mails en attente ou en échec n’ont pas pu être chargés/);
  fireEvent.click(screen.getByText("Réessayer"));
  await screen.findByText(/Quittance/);
  expect(screen.getByText(/en attente de nouvel essai/)).toBeTruthy();
});

it("2 : l’inscription ne demande que l’e-mail, l’adresse se confirme à l’activation", async () => {
  const reg = ok("register");
  const view = renderApp(<RegisterPage />);
  expect(view.container.querySelectorAll("input")).toHaveLength(1);
  fireEvent.change(view.container.querySelector("input")!, { target: { value: "a@x.fr" } });
  fireEvent.submit(view.container.querySelector("form")!);
  await waitFor(() => expect(reg).toHaveBeenCalledWith({ email: "a@x.fr" }));
  view.unmount();
  ok("setupPasswordDetails", { confirmProfile: true, profileName: "N", phone: "06", residenceAddress: "1 rue A" });
  const save = ok("setupPassword");
  const { container } = renderApp(<ChoosePasswordPage />, "/choisir-mot-de-passe?token=abc");
  fireEvent.change(await screen.findByDisplayValue("1 rue A"), { target: { value: "2 rue B" } });
  for (const input of container.querySelectorAll('input[type="password"]')) fireEvent.change(input, { target: { value: "Motdepasse123" } });
  fireEvent.click(screen.getByText(t("password.submit", "fr")));
  await waitFor(() => expect(save).toHaveBeenCalledWith("abc", "Motdepasse123", { profileName: "N", phone: "06", residenceAddress: "2 rue B" }));
});

it("3 : vider un champ après publication demande confirmation ; caution et frais renvoyés", async () => {
  const empty = { error: "LISTING_FIELDS_EMPTY", message: "Champs non renseignés : capacité.", fields: ["capacity"] };
  const save = ok("adminUpdateEstablishment").mockRejectedValueOnce(empty);
  const saved = vi.fn();
  const view = renderApp(<EditEstablishmentModal establishment={{ id: "e1", name: "V", rentalKind: "FURNISHED_TOURISM", address: null, city: "", description: "", coverMediaId: null, isVisible: true, maxGuests: 2 }} onClose={() => {}} onSaved={saved} />);
  fireEvent.click(screen.getByText("Enregistrer"));
  await waitFor(() => expect(saved).toHaveBeenCalled());
  expect(save.mock.calls[1]![1]).toMatchObject({ acceptEmpty: ["capacity"] });
  view.unmount();
  ok("adminGetSettings", settings);
  const put = ok("adminSaveSettings").mockRejectedValueOnce({ ...empty, fields: ["times"] });
  renderApp(<AdminSettingsPage />);
  await screen.findByDisplayValue("Villa");
  fireEvent.click(screen.getByText("Enregistrer"));
  await screen.findByText("Enregistré.");
  expect(put.mock.calls[1]![0]).toMatchObject({ acceptEmpty: ["times"] });
  expect(expectedProposal({ startDate: "2030-01-01", endDate: "2030-01-02", proposedPriceCents: 1, depositCents: 500, ancillaryTotalCents: 70 }, false)).toMatchObject({ depositCents: 500, ancillaryTotalCents: 70 });
});

it("4 : les logements masqués se chargent au-delà de la première page", async () => {
  ok("adminUnverifiedListings").mockImplementation(async (p) => many(p === 2 ? 101 : 100, (i) => ({ id: String(i), name: `L-${i}-`, owners: [] })));
  renderApp(<AdminCompliancePanel />);
  fireEvent.click(await screen.findByText("Afficher plus"));
  await screen.findByText("L-100-");
});

it("5 : la libération suspendue d’un flux iCal se confirme explicitement", async () => {
  const feed = { id: "f", provider: "Booking", lastSyncAt: null, lastAttemptAt: null, lastError: "ICAL_SUSPICIOUS", blocks: 3, release: { id: "s", nights: 6, ranges: [] } };
  ok("adminIcal", { feeds: [feed], exportCreatedAt: null, conflicts: [] });
  const sync = ok("adminSyncIcalFeed", { ...feed, lastError: null });
  renderApp(<IcalPanel />);
  fireEvent.click(await screen.findByText("Confirmer la libération des dates"));
  await waitFor(() => expect(sync).toHaveBeenCalledWith("f", "s"));
});

it("5 : une libération qui échoue n’est pas annoncée comme réussie", async () => {
  const feed = { id: "f", provider: "Booking", lastSyncAt: null, lastAttemptAt: null, lastError: "ICAL_SUSPICIOUS", blocks: 3, release: { id: "s", nights: 6, ranges: [] } };
  ok("adminIcal", { feeds: [feed], exportCreatedAt: null, conflicts: [] });
  ok("adminSyncIcalFeed", { ...feed, lastError: "ICAL_INVALID" });
  renderApp(<IcalPanel />);
  fireEvent.click(await screen.findByText("Confirmer la libération des dates"));
  await screen.findByText(/La synchronisation a échoué/);
  expect(screen.queryByText("Dates libérées.")).toBeNull();
});

it("6 : pré-paiement de l’année suivante et succès visible ; relances en sommeil signalées", async () => {
  const owner = (status: string) => ({ id: "o1", firstName: "Ana", lastName: "Lopez", email: "", phone: "", address: "", isCompany: false, companyName: "", establishments: [], hasSignature: false, user: null, subscription: { year: 2028, status } });
  const load = ok("adminDirectory", dir({ owners: [owner("DUE")] }));
  ok("adminSubscriptionReminders", { active: false });
  const pay = ok("adminMarkOwnerSubscriptionPaid", { year: 2028, status: "PAID", paymentEnabled: false });
  renderApp(<AdminUsersPage />);
  await screen.findByText(/relances d’abonnement sont suspendues/i);
  await screen.findByText(/Abonnement 2028 : à régler/);
  load.mockResolvedValue(dir({ owners: [owner("PAID")] }));
  fireEvent.click(screen.getByText("Marquer l’abonnement payé"));
  expect((await screen.findByText(/Abonnement 2028 marqué comme payé/)).getAttribute("role")).toBe("status");
  expect(pay).toHaveBeenCalledWith("o1", 2028);
  await screen.findByText(/Abonnement 2028 : payé/);
});

it("7 : réglages bloqués après échec, identifiants uniques", async () => {
  const get = ok("adminGetSettings").mockRejectedValueOnce({});
  ok("adminAncillaryFees", [1, 2].map((i) => ({ id: `f${i}`, label: `F${i}`, priceCents: 100, sortOrder: i, active: true })));
  const { container } = renderApp(<AdminSettingsPage />);
  await screen.findByDisplayValue("F2");
  await screen.findByRole("alert");
  await waitFor(() => expect(api.adminEstablishments).toHaveBeenCalled());
  await screen.findByText("Villa", { selector: "h2" });
  const controls = () => [screen.getByLabelText("Location"), screen.getByLabelText("Propriétaire existant"), screen.getByText("Créer un propriétaire"), ...screen.getAllByText("Supprimer"), screen.getAllByText("Ajouter").at(-1)!];
  for (const c of controls()) expect(c.matches(":disabled"), c.outerHTML).toBe(true);
  const ids = [...container.querySelectorAll("[id]")].map((e) => e.id);
  expect(new Set(ids).size).toBe(ids.length);
  get.mockResolvedValue(settings);
  fireEvent.click(screen.getByText("Réessayer"));
  await waitFor(() => { for (const c of controls()) expect(c.matches(":disabled")).toBe(false); });
});

it("7 : ville hors liste signalée sur la carte et sur la fiche admin", async () => {
  const view = renderApp(<EstablishmentsMap establishments={[{ id: "a", name: "Ailleurs", city: "Lyon" }, { id: "b", name: "Ici", city: "Sète" }]} choosingId={null} actionLabel="Voir" onSelect={() => {}} />);
  expect(screen.getAllByText(/hors de la carte/)).toHaveLength(1);
  view.unmount();
  ok("adminEstablishments", [{ ...est, city: "Lyon" }]);
  renderApp(<AdminEstablishmentsPage />);
  await screen.findByText(/Lyon.*hors du périmètre/);
});

it("7 : recherche serveur dans l’annuaire et le calendrier", async () => {
  const tn = { id: "t", lastName: "Lointain", firstName: "", establishmentName: "", email: "", phone: "", formerAddress: "", nationality: "", visaNumber: "" };
  ok("adminDirectory").mockImplementation(async (_p, q) => dir({ tenants: q ? [tn] : [] }));
  const view = renderApp(<AdminTenantsPage />);
  fireEvent.change(screen.getByLabelText("Rechercher un locataire"), { target: { value: "lointain" } });
  await screen.findByText("Lointain");
  view.unmount();
  ok("adminCalendar", { bookings: [], blocks: [], dayConfigs: [] });
  ok("adminBookings", many(100, (i) => booking(i)));
  const search = ok("adminSearchBookings", [booking(500, "Zoé Ancienne")]);
  const { container } = renderApp(<AdminCalendarPage />);
  await screen.findByText("Client 1");
  fireEvent.change(container.querySelector("#booking-search")!, { target: { value: "zoé" } });
  await screen.findByText("Zoé Ancienne");
  expect(search.mock.calls[0]![0]).toMatchObject({ q: "zoé" });
});

it("7 : quittances chargées page par page", async () => {
  vi.restoreAllMocks();
  ok("me", { id: "a1", email: "a@x.fr", role: "ADMIN" });
  ok("adminEstablishments", [est]);
  ok("adminGetSettings", settings);
  const urls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    urls.push(url);
    const second = url.includes("offset=100");
    return new Response(JSON.stringify(second ? [booking(100, "Dernier")] : many(100, (i) => booking(i))));
  }));
  renderApp(<AdminQuittancePage />);
  const more = await screen.findByText("Afficher plus");
  expect(urls.filter((u) => u.includes("/admin/bookings"))).toHaveLength(1);
  fireEvent.click(more);
  await within(screen.getByLabelText("Séjour")).findByText(/Dernier/);
});
