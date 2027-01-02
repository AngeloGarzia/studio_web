import { fireEvent, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/lib/api";
import { persistLocale, t } from "../src/lib/i18n";
import { PublicReviews } from "../src/components/PublicReviews";
import { ChatPage } from "../src/pages/ChatPage";
import { renderApp } from "./render";

vi.mock("socket.io-client", () => ({ io: () => ({ on() {}, emit() {}, disconnect() {} }) }));

beforeEach(() => {
  persistLocale("fr");
  vi.spyOn(api, "me").mockRejectedValue({ error: "UNAUTHORIZED" });
  vi.spyOn(api, "publicSettings").mockResolvedValue({ studioName: "S" } as never);
});

const rows = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ id: String(from + i) }));

describe("lot5b pagination côté client", () => {
  it("une page par défaut, la suite seulement sur demande", async () => {
    const f = vi.fn(async (url: string) => {
      const offset = Number(new URL(url, "http://x").searchParams.get("offset"));
      const page = offset === 0 ? rows(100) : rows(3, 100);
      return new Response(JSON.stringify(url.includes("directory") ? { owners: [], tenants: [], users: page, establishments: [], managers: [] } : page));
    });
    vi.stubGlobal("fetch", f);
    expect(await api.adminBookings()).toHaveLength(100);
    expect(await api.adminBookings(2)).toHaveLength(103);
    expect(await api.myBookings()).toHaveLength(100);
    expect(await api.myBookings(2)).toHaveLength(103);
    expect(await api.adminPendingReviews()).toHaveLength(100);
    expect(await api.adminPendingReviews(2)).toHaveLength(103);
    expect(await api.adminPublishedReviews()).toHaveLength(100);
    expect(await api.adminPublishedReviews(2)).toHaveLength(103);
    expect((await api.adminDirectory()).users).toHaveLength(100);
    expect((await api.adminDirectory(2)).users).toHaveLength(103);
    expect(await api.adminSearchBookings({ started: true }, 2)).toHaveLength(103);
  });

  it("chat : les messages précédents se chargent à la demande", async () => {
    vi.spyOn(api, "me").mockResolvedValue({ id: "u1", email: "u@x.fr", role: "CLIENT" });
    vi.spyOn(api, "chatConversation").mockResolvedValue({ id: "c1", clientId: "u1" } as never);
    const msg = (i: number) => ({ id: `m${i}`, conversationId: "c1", senderId: "u1", body: `msg-${i}`, createdAt: "2027-01-02T10:00:00Z" });
    const load = vi.spyOn(api, "chatMessages").mockImplementation(async (_c, before) => (before ? [msg(0)] : rows(50, 1).map((r) => msg(Number(r.id)))));
    const { container } = renderApp(<ChatPage />);
    fireEvent.click(await screen.findByText(t("chat.older", "fr")));
    await screen.findByText("msg-0");
    expect(load).toHaveBeenLastCalledWith("c1", "m1");
    expect(container.textContent!.indexOf("msg-0")).toBeLessThan(container.textContent!.indexOf("msg-1"));
    expect(screen.queryByText(t("chat.older", "fr"))).toBeNull();
  });

  it("avis publics : suite chargée, erreur signalée", async () => {
    const load = vi.spyOn(api, "publicReviews").mockRejectedValueOnce({}).mockResolvedValue([{ rating: 4, body: "second", ownerReply: null, createdAt: "" }]);
    renderApp(<PublicReviews slug="v" initial={[{ rating: 5, body: "premier", ownerReply: null }]} total={2} />);
    fireEvent.click(screen.getByText(t("lodging.moreReviews", "fr")));
    await screen.findByRole("alert");
    fireEvent.click(screen.getByText(t("lodging.moreReviews", "fr")));
    await screen.findByText(/second/);
    expect(load).toHaveBeenLastCalledWith("v", 1);
    expect(screen.queryByText(t("lodging.moreReviews", "fr"))).toBeNull();
  });
});
