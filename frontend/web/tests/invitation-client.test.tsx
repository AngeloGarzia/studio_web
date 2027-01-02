import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/lib/api";
import { persistLocale } from "../src/lib/i18n";
import { ClientInvitationPage } from "../src/pages/ClientInvitationPage";
import { renderApp } from "./render";

beforeEach(() => {
  persistLocale("fr");
  vi.spyOn(api, "me").mockRejectedValue({ error: "UNAUTHORIZED" });
  vi.spyOn(api, "clientInvitationDetails").mockResolvedValue({
    status: "PENDING_ACCEPTANCE", lodgingName: "Villa Azur", startDate: "2030-06-10", endDate: "2030-06-12",
    notes: null, platform: null, firstName: "Saisi", lastName: "Tiers", phone: "0601020304", expiresAt: "2030-06-01T00:00:00Z"
  });
});

describe("invitation client", () => {
  it("affiche le séjour, les dates non bloquées et accepte avec les coordonnées confirmées", async () => {
    const decide = vi.spyOn(api, "decideClientInvitation").mockResolvedValue({ ok: true, status: "ACCEPTED", bookingId: "b1" });
    renderApp(<ClientInvitationPage />, "/invitation-client?invitation=i1&token=jeton-test-123456");
    await screen.findByText(/Villa Azur/);
    expect(screen.getByText(/dates ne sont pas bloquées/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Votre prénom/), { target: { value: "Vrai" } });
    fireEvent.click(screen.getByText("Accepter"));
    await waitFor(() => expect(decide).toHaveBeenCalledWith("i1", "jeton-test-123456", true, { firstName: "Vrai", lastName: "Tiers", phone: "0601020304" }));
    await screen.findByText(/réservation est confirmée/);
  });

  it("refus explicite sans coordonnées envoyées", async () => {
    const decide = vi.spyOn(api, "decideClientInvitation").mockResolvedValue({ ok: true, status: "REFUSED" });
    renderApp(<ClientInvitationPage />, "/invitation-client?invitation=i1&token=jeton-test-123456");
    await screen.findByText(/Villa Azur/);
    fireEvent.click(screen.getByText("Refuser"));
    await waitFor(() => expect(decide).toHaveBeenCalledWith("i1", "jeton-test-123456", false, undefined));
    await screen.findByText(/Aucune réservation/);
  });
});
