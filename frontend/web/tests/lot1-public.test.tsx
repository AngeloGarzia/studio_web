import React from "react";
import { Route, Routes } from "react-router-dom";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, type ChatMessage, type PublicSettings } from "../src/lib/api";
import { persistLocale, t } from "../src/lib/i18n";
import { EstablishmentsMap } from "../src/components/EstablishmentsMap";
import { ChatPage } from "../src/pages/ChatPage";
import { HomePage } from "../src/pages/HomePage";
import { renderApp } from "./render";

const sockets = vi.hoisted(() => ({ handlers: {} as Record<string, (p?: unknown) => void> }));
vi.mock("socket.io-client", () => ({
  io: () => ({
    on: (e: string, h: (p?: unknown) => void) => {
      sockets.handlers[e] = h;
    },
    emit: () => {},
    disconnect: () => {}
  })
}));

vi.mock("@fullcalendar/react", async () => {
  const R = await import("react");
  const Cal = R.forwardRef((props: { dateClick: (a: { dateStr: string; date: Date }) => void }, ref) => {
    R.useImperativeHandle(ref, () => ({ getApi: () => ({ select() {}, unselect() {} }) }));
    return (
      <div data-testid="cal">
        {["2030-06-10", "2030-06-11", "2030-06-12", "2030-06-14", "2030-06-20", "2000-01-01"].map((d) => (
          <button key={d} onClick={() => props.dateClick({ dateStr: d, date: new Date(`${d}T00:00:00`) })}>
            {d}
          </button>
        ))}
      </div>
    );
  });
  return { default: Cal };
});

const settings: PublicSettings = {
  studioName: "Studio",
  heroPoints: "",
  heroPointsEn: "",
  ownerName: null,
  address: null,
  city: "Sète",
  phone: null,
  publicEmail: null,
  lodgingType: null,
  surfaceM2: null,
  equipments: [],
  socialLinks: [],
  minNights: 1,
  checkInTime: null,
  checkOutTime: null,
  maintenanceMode: false
};

beforeEach(() => {
  sockets.handlers = {};
  vi.spyOn(api, "me").mockRejectedValue({ error: "UNAUTHORIZED" });
  vi.spyOn(api, "publicSettings").mockResolvedValue(settings);
  vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", { status: 200 })));
});

describe("lot1.1 carte blanche", () => {
  const map = (rows: Array<{ id: string; name: string; city?: string }>) => (
    <React.StrictMode>
      <EstablishmentsMap establishments={rows} choosingId={null} actionLabel="Voir" onSelect={() => {}} />
    </React.StrictMode>
  );
  const rows = [{ id: "a", name: "Villa", city: "Sète" }];

  it("initialise Leaflet quand le catalogue arrive après le premier rendu, puis après vidage", () => {
    const view = renderApp(map([]));
    expect(view.container.querySelector(".leaflet-container")).toBeNull();
    view.rerender(map(rows));
    expect(view.container.querySelector(".leaflet-container")).not.toBeNull();
    view.rerender(map([]));
    view.rerender(map(rows));
    expect(view.container.querySelector(".leaflet-container")).not.toBeNull();
  });

  it("place une zone approximative par commune et ignore tout GPS ou adresse fournis", () => {
    const leaky = { id: "b", name: "Loft", city: "sete", address: "12 rue Secrète", latitude: 43.123456, longitude: 3.654321 };
    const view = renderApp(map([...rows, leaky, { id: "c", name: "Mas", city: "Mèze" }]));
    const zones = [...view.container.querySelectorAll("[data-zone]")];
    expect(zones.map((z) => z.getAttribute("data-zone")).sort()).toEqual(["Mèze", "Sète"]);
    expect(view.container.innerHTML).not.toContain("Secrète");
    expect(view.container.innerHTML).not.toContain("43.123456");
  });
});

describe("lot1.2 chat dupliqué", () => {
  const msg: ChatMessage = { id: "m1", conversationId: "c1", senderId: "u1", body: "Bonjour unique", createdAt: "2027-01-02T10:00:00Z" };
  const emit = (m: ChatMessage) => act(() => sockets.handlers["chat:new_message"]!({ conversationId: "c1", message: m }));

  async function open(role: "CLIENT" | "MANAGER") {
    vi.spyOn(api, "me").mockResolvedValue({ id: "u1", email: "u@x.fr", role });
    const conv = { id: "c1", clientId: "u9", client: { email: "", profileName: "Client" } };
    vi.spyOn(api, "chatConversation").mockImplementation(async () => (role === "CLIENT" ? conv : [{ ...conv }]));
    vi.spyOn(api, "chatMessages").mockResolvedValue([]);
    renderApp(<ChatPage />);
    await waitFor(() => expect(sockets.handlers["chat:new_message"]).toBeTypeOf("function"));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: msg.body } });
  }

  for (const role of ["CLIENT", "MANAGER"] as const) {
    it(`${role} : socket puis réponse API n’affiche qu’un message`, async () => {
      await open(role);
      let resolve!: (m: ChatMessage) => void;
      vi.spyOn(api, "chatSend").mockReturnValue(new Promise((r) => (resolve = r)));
      fireEvent.click(screen.getByText(role === "CLIENT" ? t("chat.send", "fr") : "Envoyer"));
      emit(msg);
      await act(async () => resolve({ ...msg }));
      expect(screen.getAllByText(msg.body)).toHaveLength(1);
    });
    it(`${role} : réponse API puis socket rejoué n’affiche qu’un message`, async () => {
      await open(role);
      vi.spyOn(api, "chatSend").mockResolvedValue(msg);
      fireEvent.click(screen.getByText(role === "CLIENT" ? t("chat.send", "fr") : "Envoyer"));
      await screen.findByText(msg.body);
      emit({ ...msg });
      emit({ ...msg, id: "m2" });
      expect(screen.getAllByText(msg.body)).toHaveLength(2);
    });
  }
});

describe("lot1.3 erreurs calendrier", () => {
  async function open() {
    vi.spyOn(api, "publicEstablishmentBySlug").mockResolvedValue({
      id: "e1", slug: "villa", name: "Villa", rentalKind: "FURNISHED_TOURISM", description: "Desc", summary: "Desc",
      city: "Sète", distanceThermesKm: null, coverUrl: null, ringImages: [], equipments: [], reviews: []
    } as never);
    vi.spyOn(api, "choosePublicEstablishment").mockResolvedValue({ ok: true, establishmentId: "e1" });
    vi.spyOn(api, "publicPortfolio").mockResolvedValue([]);
    vi.spyOn(api, "publicStayPromoRules").mockResolvedValue([]);
    vi.spyOn(api, "publicBookingPricingPreview").mockRejectedValue({ error: "X" });
    vi.spyOn(api, "publicCalendar").mockResolvedValue({
      bookings: [{ startDate: "2030-06-12T00:00:00.000Z", endDate: "2030-06-13T00:00:00.000Z" }],
      blocks: [],
      dayConfigs: [10, 11, 12, 13, 14].map((d) => ({ date: `2030-06-${d}T00:00:00.000Z`, priceCents: 5000 }))
    });
  }
  async function show(locale: "fr" | "en") {
    persistLocale(locale);
    await open();
    const view = renderApp(
      <Routes><Route path="/logement/:slug" element={<HomePage />} /></Routes>,
      "/logement/villa"
    );
    await waitFor(() => expect(view.container.querySelector(".sdg-home-calendar button")).not.toBeNull());
    fireEvent.click(view.container.querySelector(".sdg-home-calendar button")!);
    await waitFor(() => expect(api.publicStayPromoRules).toHaveBeenCalled());
    await screen.findByTestId("cal");
    return view.container.querySelector(".sdg-home-calendar") as HTMLElement;
  }

  for (const locale of ["fr", "en"] as const) {
    it(`${locale} : chaque clic refusé sans sélection est expliqué près du calendrier`, async () => {
      const box = await show(locale);
      fireEvent.click(screen.getByText("2030-06-12"));
      expect(box.querySelector("[role=alert]")?.textContent).toBe(t("cal.taken", locale));
      fireEvent.click(screen.getByText("2030-06-20"));
      expect(box.querySelector("[role=alert]")?.textContent).toBe(t("cal.needPricedArrival", locale));
      fireEvent.click(screen.getByText("2030-06-10"));
      expect(box.querySelector("[role=alert]")).toBeNull();
      fireEvent.click(screen.getByText("2030-06-10"));
      expect(box.querySelector("[role=alert]")?.textContent).toBe(t("cal.departureAfter", locale));
    });
  }

  it("lot3.1 R1 : la demande sans compte attend le code reçu par e-mail", async () => {
    await show("fr");
    const send = vi.spyOn(api, "publicBookingRequest").mockResolvedValueOnce({ ok: true, verificationRequired: true }).mockResolvedValueOnce({ ok: true });
    fireEvent.click(screen.getByText("2030-06-10"));
    fireEvent.click(screen.getByText("2030-06-12"));
    const fill = (k: "booking.name" | "booking.email" | "booking.phone", v: string) =>
      fireEvent.change(screen.getByText(t(k, "fr"), { selector: "label" }).nextElementSibling!, { target: { value: v } });
    fill("booking.name", "Ana");
    fill("booking.email", "ana@x.fr");
    fill("booking.phone", "0601020304");
    fireEvent.click(screen.getByText(t("booking.send", "fr")));
    const code = await screen.findByLabelText(t("booking.code", "fr"));
    expect(screen.queryByText(t("booking.sentGuest", "fr"))).toBeNull();
    fireEvent.change(code, { target: { value: "123456" } });
    fireEvent.click(screen.getByText(t("booking.send", "fr")));
    await screen.findByText(t("booking.sentGuest", "fr"));
    expect(send.mock.calls[1]![0].verificationCode).toBe("123456");
  });

  it("une date passée avec sélection active et un départ ajusté restent visibles", async () => {
    const box = await show("fr");
    fireEvent.click(screen.getByText("2030-06-10"));
    fireEvent.click(screen.getByText("2030-06-14"));
    expect(box.querySelector("[role=status]")?.textContent).toBe(t("cal.adjusted", "fr"));
    fireEvent.click(screen.getByText("2000-01-01"));
    expect(box.querySelector("[role=alert]")?.textContent).toBe(t("cal.past", "fr"));
  });
});
