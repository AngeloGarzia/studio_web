import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { api } from "../src/lib/api";
import { IcalPanel } from "../src/components/IcalPanel";
import { AdminCompliancePanel } from "../src/pages/admin/AdminCompliancePanel";
import { renderApp } from "./render";

const ranges = Array.from({ length: 50 }, (_, i) => ({ startDate: `2030-06-${String((i % 28) + 1).padStart(2, "0")}`, endDate: "2030-07-01" }));
const heldFeed = {
  id: "f",
  provider: "Airbnb",
  lastSyncAt: "2027-01-02T10:00:00Z",
  lastAttemptAt: "2027-01-02T11:00:00Z",
  lastError: "ICAL_SUSPICIOUS",
  blocks: 60,
  release: { id: "snap", nights: 60, ranges, rangesTotal: 60, cumulativeNights: 60 }
};

beforeEach(() => {
  vi.spyOn(api, "me").mockRejectedValue({ error: "UNAUTHORIZED" });
  vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", { status: 200 })));
  vi.spyOn(window, "confirm").mockReturnValue(true);
});

it("4 : fermé avec existant — panneau restreint, confirmation/suppression/révocation seulement", async () => {
  vi.spyOn(api, "adminIcal").mockResolvedValue({
    enabled: false,
    trial: false,
    feeds: [heldFeed],
    exportCreatedAt: "2027-01-02T10:00:00Z",
    conflicts: []
  });
  const sync = vi.spyOn(api, "adminSyncIcalFeed").mockResolvedValue({ ...heldFeed, lastError: null, release: null });
  const remove = vi.spyOn(api, "adminRemoveIcalFeed").mockResolvedValue({ ok: true });
  const revoke = vi.spyOn(api, "adminRevokeIcalExport").mockResolvedValue({ ok: true });
  renderApp(<IcalPanel />);
  await screen.findByText(/60 nuits à libérer/);
  expect(screen.getByText(/10 autres périodes/)).toBeTruthy();
  expect(screen.getByText(/60 nuits en 60 périodes au total/)).toBeTruthy();
  expect(screen.queryByLabelText("Lien iCal Airbnb ou Booking")).toBeNull();
  expect(screen.queryByText("Ajouter")).toBeNull();
  expect(screen.queryByText("Synchroniser maintenant")).toBeNull();
  expect(screen.queryByText("Créer un nouveau lien")).toBeNull();
  fireEvent.click(screen.getByText("Confirmer la libération des dates"));
  await waitFor(() => expect(sync).toHaveBeenCalledWith("f", "snap"));
  fireEvent.click(screen.getByText("Supprimer"));
  await waitFor(() => expect(remove).toHaveBeenCalledWith("f"));
  fireEvent.click(screen.getByText("Révoquer le lien"));
  await waitFor(() => expect(revoke).toHaveBeenCalled());
});

it("4 : fermé sans existant — panneau masqué", async () => {
  vi.spyOn(api, "adminIcal").mockResolvedValue({ enabled: false, trial: false, feeds: [], exportCreatedAt: null, conflicts: [] });
  renderApp(<IcalPanel />);
  await waitFor(() => expect(screen.queryByText(/Synchronisation Airbnb/)).toBeNull());
});

it("4 : l’admin voit les suspensions iCal et peut confirmer la libération", async () => {
  vi.spyOn(api, "adminIcalHeld").mockResolvedValue([
    { ...heldFeed, lodgingName: "Villa", establishmentId: "e1", heldSince: "2027-01-01T10:00:00Z" }
  ]);
  const resolve = vi.spyOn(api, "adminResolveIcalHeld").mockResolvedValue({ ...heldFeed, lastError: null, release: null });
  renderApp(<AdminCompliancePanel />);
  await screen.findByText(/Suspensions iCal/);
  expect(screen.getByText(/Villa · Airbnb/)).toBeTruthy();
  expect(screen.getByText(/60 nuits à libérer/)).toBeTruthy();
  fireEvent.click(screen.getByText("Confirmer la libération"));
  await waitFor(() => expect(resolve).toHaveBeenCalledWith("f", "snap"));
});
