import { describe, expect, it } from "vitest";
import { prisma } from "../src/infra/db.js";
import { createClient, createOwnerA, createOwnerB } from "./factories.js";
import { cookieClient, loginCookieClient } from "./http.js";

async function seedTwoLodgings() {
  const a = await prisma.establishment.create({
    data: {
      name: "Logement A",
      slug: "logement-a",
      isDefault: true,
      isVisible: true,
      publicationStatus: "PUBLISHED",
      settings: { create: { studioName: "Logement A", city: "Balaruc-les-Bains", equipments: [] } },
      dayConfigs: {
        create: {
          date: new Date("2027-07-10T00:00:00.000Z"),
          priceCents: 11000,
          arrivalAllowed: true,
          departureAllowed: true
        }
      }
    }
  });
  const b = await prisma.establishment.create({
    data: {
      name: "Logement B",
      slug: "logement-b",
      isDefault: false,
      isVisible: true,
      publicationStatus: "PUBLISHED",
      settings: { create: { studioName: "Logement B", city: "Balaruc-les-Bains", equipments: [] } },
      dayConfigs: {
        create: {
          date: new Date("2027-07-10T00:00:00.000Z"),
          priceCents: 22000,
          arrivalAllowed: true,
          departureAllowed: true
        }
      }
    }
  });
  return { a, b };
}

function calendarPrices(body: { dayConfigs?: Array<{ priceCents: number }> }): number[] {
  return (body.dayConfigs ?? []).map((row) => row.priceCents);
}

describe("logement choisi par un client", () => {
  it("un client qui choisit B voit le calendrier de B, et sa réservation et sa conversation sont sur B", async () => {
    const { a, b } = await seedTwoLodgings();
    const client = await createClient("client-lodging@test.local");
    const agent = await loginCookieClient(client);

    const chosen = await agent.post(`/api/public/establishments/${b.id}/choose`);
    expect(chosen.status).toBe(200);

    const calendar = await agent.get("/api/public/calendar").query({
      from: "2027-07-01",
      to: "2027-07-31"
    });
    expect(calendar.status).toBe(200);
    expect(calendarPrices(calendar.body)).toContain(22000);
    expect(calendarPrices(calendar.body)).not.toContain(11000);

    const settings = await agent.get("/api/public/settings");
    expect(settings.status).toBe(200);
    expect(settings.body.studioName).toBe("Logement B");

    const booking = await agent.post("/api/bookings").send({
      startDate: "2027-08-01",
      endDate: "2027-08-03"
    });
    expect(booking.status).toBe(200);

    const bookingRow = await prisma.booking.findFirstOrThrow({ where: { userId: client.id } });
    expect(bookingRow.establishmentId).toBe(b.id);
    expect(bookingRow.establishmentId).not.toBe(a.id);

    const conversation = await agent.get("/api/chat/conversation");
    expect(conversation.status).toBe(200);
    const convRow = await prisma.conversation.findFirstOrThrow({ where: { clientId: client.id } });
    expect(convRow.establishmentId).toBe(b.id);
    expect(conversation.body.id).toBe(convRow.id);

    await prisma.establishment.update({ where: { id: b.id }, data: { isVisible: false } });
    const fallback = await agent.get("/api/public/calendar").query({
      from: "2027-07-01",
      to: "2027-07-31"
    });
    expect(fallback.status).toBe(200);
    expect(calendarPrices(fallback.body)).toContain(11000);
    expect(calendarPrices(fallback.body)).not.toContain(22000);
  });
});

describe("cookie public et managers", () => {
  it("un manager qui ouvre un autre logement voit le calendrier public de ce logement", async () => {
    const ownerA = await createOwnerA();
    const ownerB = await createOwnerB();
    await prisma.dayConfig.create({
      data: {
        establishmentId: ownerA.lodging.id,
        date: new Date("2027-07-10T00:00:00.000Z"),
        priceCents: 11000
      }
    });
    await prisma.dayConfig.create({
      data: {
        establishmentId: ownerB.lodging.id,
        date: new Date("2027-07-10T00:00:00.000Z"),
        priceCents: 22000
      }
    });

    const agent = await loginCookieClient(ownerA.owner);
    const chosen = await agent.post(`/api/public/establishments/${ownerB.lodging.id}/choose`);
    expect(chosen.status).toBe(200);

    const calendar = await agent.get("/api/public/calendar").query({
      from: "2027-07-01",
      to: "2027-07-31"
    });
    expect(calendar.status).toBe(200);
    expect(calendarPrices(calendar.body)).toContain(22000);
    expect(calendarPrices(calendar.body)).not.toContain(11000);

    const adminCalendar = await agent.get("/api/admin/calendar").query({
      from: "2027-07-01",
      to: "2027-07-31"
    });
    expect(adminCalendar.status).toBe(200);
    expect(calendarPrices(adminCalendar.body)).toContain(11000);
    expect(calendarPrices(adminCalendar.body)).not.toContain(22000);
  });
});

describe("visiteur", () => {
  it("un visiteur qui choisit B voit le calendrier de B", async () => {
    const { b } = await seedTwoLodgings();
    const agent = cookieClient();
    expect((await agent.post(`/api/public/establishments/${b.id}/choose`)).status).toBe(200);
    const calendar = await agent.get("/api/public/calendar").query({
      from: "2027-07-01",
      to: "2027-07-31"
    });
    expect(calendar.status).toBe(200);
    expect(calendarPrices(calendar.body)).toContain(22000);
    expect(calendarPrices(calendar.body)).not.toContain(11000);
  });
});
