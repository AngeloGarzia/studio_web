import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { api } from "../src/lib/api";
import { IcalPanel } from "../src/components/IcalPanel";
import { AdminCompliancePanel } from "../src/pages/admin/AdminCompliancePanel";
import { renderApp } from "./render";

const conflict = { id: "c", provider: "Airbnb", lodgingName: "Villa", startDate: "2030-06-10", endDate: "2030-06-12", bookingStart: "2030-06-11", bookingEnd: "2030-06-14" };
const feed = { id: "f", provider: "Airbnb", lastSyncAt: "2027-01-02T10:00:00Z", lastAttemptAt: "2027-01-02T11:00:00Z", lastError: "ICAL_TIMEOUT", blocks: 2 };

beforeEach(() => {
  vi.spyOn(api, "me").mockRejectedValue({ error: "UNAUTHORIZED" });
  vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", { status: 200 })));
  vi.spyOn(window, "confirm").mockReturnValue(true);
});

it("P3 : dernière synchro, erreur et conflit visibles ; ajout, synchro et suppression", async () => {
  vi.spyOn(api, "adminIcal").mockResolvedValue({ feeds: [feed], exportCreatedAt: null, conflicts: [conflict] });
  const add = vi.spyOn(api, "adminAddIcalFeed").mockRejectedValueOnce({ error: "ICAL_URL_REFUSED" }).mockResolvedValue({ ...feed, lastError: null });
  const sync = vi.spyOn(api, "adminSyncIcalFeed").mockResolvedValue({ ...feed, lastError: null });
  const remove = vi.spyOn(api, "adminRemoveIcalFeed").mockResolvedValue({ ok: true });
  const changed = vi.fn(async () => {});
  renderApp(<IcalPanel onChanged={changed} />);
  await screen.findByText(/Dernière synchronisation/);
  expect(screen.getByText(/n’a pas répondu à temps/)).toBeTruthy();
  expect(screen.getByText(/11\/06\/2030/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Lien iCal Airbnb ou Booking"), { target: { value: "https://x.test/a" } });
  fireEvent.click(screen.getByText("Ajouter"));
  await screen.findByText(/lien iCal Airbnb ou Booking valide/);
  fireEvent.click(screen.getByText("Ajouter"));
  await screen.findByText("Calendrier ajouté.");
  expect(add).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByText("Synchroniser maintenant"));
  await screen.findByText("Calendrier synchronisé.");
  expect(sync).toHaveBeenCalledWith("f");
  fireEvent.click(screen.getByText("Supprimer"));
  await waitFor(() => expect(remove).toHaveBeenCalledWith("f"));
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(3));
});

it("P3 : le lien d’export est créé puis révoqué", async () => {
  vi.spyOn(api, "adminIcal").mockResolvedValueOnce({ feeds: [], exportCreatedAt: null, conflicts: [] }).mockResolvedValue({ feeds: [], exportCreatedAt: "2027-01-02T10:00:00Z", conflicts: [] });
  vi.spyOn(api, "adminCreateIcalExport").mockResolvedValue({ path: "/api/public/ical/abc.ics" });
  const revoke = vi.spyOn(api, "adminRevokeIcalExport").mockResolvedValue({ ok: true });
  renderApp(<IcalPanel />);
  fireEvent.click(await screen.findByText("Créer un lien d’export"));
  expect(((await screen.findByLabelText("Lien d’export iCal")) as HTMLInputElement).value).toMatch(/^https?:\/\/.*\/api\/public\/ical\/abc\.ics$/);
  fireEvent.click(await screen.findByText("Révoquer le lien"));
  await waitFor(() => expect(revoke).toHaveBeenCalled());
  await waitFor(() => expect(screen.queryByLabelText("Lien d’export iCal")).toBeNull());
});

it("P3 : l’admin voit les conflits", async () => {
  vi.spyOn(api, "adminIcalConflicts").mockResolvedValue([conflict]);
  renderApp(<AdminCompliancePanel />);
  await screen.findByText(/Villa · Réservation confirmée/);
});
