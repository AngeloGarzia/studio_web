import { describe, expect, it } from "vitest";
import { prisma } from "../src/infra/db.js";
import { createAdmin, createClient, seedVisibleEstablishment } from "./factories.js";
import { httpClient, loginCookieClient } from "./http.js";

const STAY = { startDate: "2027-09-10", endDate: "2027-09-13" };

function publicBody(email: string, dates = STAY) {
  return {
    ...dates,
    name: "Invité Test",
    email,
    phone: "0601020304"
  };
}

async function seedStayWorld() {
  const lodging = await seedVisibleEstablishment("Logement réservation");
  return lodging;
}

describe("fiabilité des réservations", () => {
  it("deux demandes simultanées : une seule réussit", async () => {
    await seedStayWorld();

    const [first, second] = await Promise.all([
      httpClient().post("/api/public/booking-request").send(publicBody("race-a@test.local")),
      httpClient().post("/api/public/booking-request").send(publicBody("race-b@test.local"))
    ]);

    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([200, 409]);
    const failed = first.status === 409 ? first : second;
    expect(failed.body).toEqual({ error: "DATES_UNAVAILABLE" });
    expect(await prisma.booking.count()).toBe(1);
  });

  it("refuse les dates passées pour une demande publique et un client", async () => {
    await seedStayWorld();
    const past = { startDate: "2026-01-10", endDate: "2026-01-12" };

    const anonymous = await httpClient().post("/api/public/booking-request").send(publicBody("past-anon@test.local", past));
    expect(anonymous.status).toBe(400);
    expect(anonymous.body).toEqual({ error: "PAST_DATES" });

    const client = await createClient("past-client@test.local");
    const agent = await loginCookieClient(client);
    const authed = await agent.post("/api/bookings").send(past);
    expect(authed.status).toBe(400);
    expect(authed.body).toEqual({ error: "PAST_DATES" });
  });

  it("refuse un séjour plus court que minNights", async () => {
    const lodging = await seedStayWorld();
    await prisma.siteSettings.update({
      where: { establishmentId: lodging.id },
      data: { minNights: 3 }
    });

    const res = await httpClient()
      .post("/api/public/booking-request")
      .send(publicBody("min-nights@test.local", { startDate: "2027-09-10", endDate: "2027-09-12" }));
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: "MIN_NIGHTS" });
  });

  it("refuse une demande publique ou client si la maintenance est active", async () => {
    const lodging = await seedStayWorld();
    await prisma.siteSettings.update({
      where: { establishmentId: lodging.id },
      data: { maintenanceMode: true }
    });

    const anonymous = await httpClient().post("/api/public/booking-request").send(publicBody("maint-anon@test.local"));
    expect(anonymous.status).toBe(409);
    expect(anonymous.body).toEqual({ error: "MAINTENANCE_MODE" });

    const client = await createClient("maint-client@test.local");
    const agent = await loginCookieClient(client);
    const authed = await agent.post("/api/bookings").send(STAY);
    expect(authed.status).toBe(409);
    expect(authed.body).toEqual({ error: "MAINTENANCE_MODE" });
  });

  it("l’ADMIN peut encore saisir un séjour passé", async () => {
    await seedStayWorld();
    const admin = await createAdmin("admin-past@test.local");
    const agent = await loginCookieClient(admin);

    const res = await agent.post("/api/admin/bookings").send({
      startDate: "2026-01-10",
      endDate: "2026-01-12",
      client: {
        firstName: "Ada",
        lastName: "Lovelace",
        email: "ada-past@test.local",
        phone: "0601020304"
      }
    });
    expect(res.status).toBe(201);
    expect(await prisma.booking.count()).toBe(1);
  });

  it("un départ le jour d’une arrivée reste permis", async () => {
    await seedStayWorld();
    const first = await httpClient()
      .post("/api/public/booking-request")
      .send(publicBody("turn-a@test.local", { startDate: "2027-09-10", endDate: "2027-09-13" }));
    expect(first.status).toBe(200);

    const second = await httpClient()
      .post("/api/public/booking-request")
      .send(publicBody("turn-b@test.local", { startDate: "2027-09-13", endDate: "2027-09-15" }));
    expect(second.status).toBe(200);
    expect(await prisma.booking.count()).toBe(2);
  });

  it("un changement de statut vers CONFIRMED refuse un chevauchement", async () => {
    await seedStayWorld();
    const first = await httpClient()
      .post("/api/public/booking-request")
      .send(publicBody("status-a@test.local"));
    expect(first.status).toBe(200);

    const booking = await prisma.booking.findFirstOrThrow();
    await prisma.calendarBlock.create({
      data: {
        establishmentId: booking.establishmentId,
        startDate: booking.startDate,
        endDate: booking.endDate
      }
    });

    const admin = await createAdmin("admin-status@test.local");
    const agent = await loginCookieClient(admin);
    const overlap = await agent.post(`/api/admin/bookings/${booking.id}/status`).send({ status: "CONFIRMED" });
    expect(overlap.status).toBe(409);
    expect(overlap.body).toEqual({ error: "DATES_UNAVAILABLE" });
    expect((await prisma.booking.findUniqueOrThrow({ where: { id: booking.id } })).status).toBe("PENDING");
  });

  it("une nuit sans tarif n’est plus comptée à 0 €", async () => {
    const lodging = await seedStayWorld();
    await prisma.dayConfig.create({
      data: {
        establishmentId: lodging.id,
        date: new Date("2027-09-10T00:00:00.000Z"),
        priceCents: 12000
      }
    });

    const res = await httpClient().post("/api/public/booking-pricing-preview").send({
      startDate: "2027-09-10",
      endDate: "2027-09-12"
    });
    expect(res.status).toBe(200);
    expect(res.body.priceOnRequest).toBe(true);
    expect(res.body.nights.some((night: { missingConfig: boolean }) => night.missingConfig)).toBe(true);
    expect(res.body.totalCents).toBeNull();
    expect(res.body.grandTotalCents).toBeNull();
  });
});
