import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { api } from "../src/lib/api";
import { t } from "../src/lib/i18n";
import { IcalPanel } from "../src/components/IcalPanel";
import { renderApp } from "./render";

const feed = { id: "f", provider: "Airbnb", lastSyncAt: null, lastAttemptAt: "2027-01-02T11:00:00Z", lastError: null as string | null, blocks: 0 };
const view = (feeds: object[], extra = {}) => vi.spyOn(api, "adminIcal").mockResolvedValue({ enabled: true, feeds, exportCreatedAt: null, conflicts: [], ...extra } as never);

beforeEach(() => {
  vi.spyOn(api, "me").mockRejectedValue({ error: "UNAUTHORIZED" });
  vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", { status: 200 })));
  vi.spyOn(window, "confirm").mockReturnValue(true);
});

it("1 : refus de prolongation sur logement archivé en français et en anglais", () => {
  expect(t("decision.archived", "fr")).toMatch(/n’est plus proposé/);
  expect(t("decision.archived", "en")).toMatch(/no longer available/);
});

it("6 : interrupteur fermé, aucun panneau", async () => {
  const load = view([], { enabled: false });
  const { container } = renderApp(<IcalPanel />);
  await waitFor(() => expect(load).toHaveBeenCalled());
  await new Promise((r) => setTimeout(r, 20));
  expect(container.textContent).toBe("");
});

it("6 : l’admin sait que l’essai est fermé aux propriétaires", async () => {
  view([], { trial: true });
  renderApp(<IcalPanel />);
  await screen.findByText(/fermé aux propriétaires/);
});

it("6 : un ajout dont la première synchro échoue est annoncé comme un échec", async () => {
  const load = view([]);
  vi.spyOn(api, "adminAddIcalFeed").mockImplementation(async () => {
    const bad = { ...feed, lastError: "ICAL_INVALID" };
    load.mockResolvedValue({ enabled: true, feeds: [bad], exportCreatedAt: null, conflicts: [] });
    return bad;
  });
  renderApp(<IcalPanel />);
  fireEvent.change(await screen.findByLabelText("Lien iCal Airbnb ou Booking"), { target: { value: "https://x.test/a" } });
  fireEvent.click(screen.getByText("Ajouter"));
  await screen.findByText(/La synchronisation a échoué/);
  await screen.findByText(/n’est pas un calendrier iCal valide/);
  expect(screen.queryByText("Calendrier ajouté.")).toBeNull();
});

it("6 : la confirmation montre les nuits et renvoie l’instantané vu", async () => {
  const held = { ...feed, lastError: "ICAL_SUSPICIOUS", blocks: 2, release: { id: "snap1", nights: 20, ranges: [{ startDate: "2030-06-10", endDate: "2030-06-30" }] } };
  view([held]);
  const sync = vi.spyOn(api, "adminSyncIcalFeed").mockResolvedValue(feed);
  renderApp(<IcalPanel />);
  await screen.findByText(/20 nuits/);
  expect(screen.getByText(/10\/06\/2030/)).toBeTruthy();
  fireEvent.click(screen.getByText("Confirmer la libération des dates"));
  await waitFor(() => expect(sync).toHaveBeenCalledWith("f", "snap1"));
});
