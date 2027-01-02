import { describe, expect, it } from "vitest";
import { prisma } from "../src/infra/db.js";
import { authenticateToken } from "../src/middleware/auth.js";
import { createAdmin, createClient, createManagerWithLodgings, createOwnerA, seedVisibleEstablishment, type TestUser } from "./factories.js";
import { httpClient, loginCookieClient } from "./http.js";

async function cookieFor(u: TestUser) {
  const res = await httpClient().post("/api/auth/login").send({ email: u.email, password: u.password });
  return (res.headers["set-cookie"] as unknown as string[])[0]!.split(";")[0]!;
}
const me = (cookie: string) => httpClient().get("/api/me").set("Cookie", cookie);

describe("lot6 sessions", () => {
  it("logout : le jeton rejoué est refusé partout, l’autre session est fermée aussi", async () => {
    await seedVisibleEstablishment();
    const u = await createClient();
    const a = await cookieFor(u);
    const b = await cookieFor(u);
    expect(a).not.toBe(b);
    expect((await me(a)).status).toBe(200);
    expect((await httpClient().post("/api/auth/logout").set("Cookie", a)).status).toBe(200);
    expect((await me(a)).status).toBe(401);
    expect((await httpClient().get("/api/bookings/me").set("Cookie", a)).status).toBe(401);
    expect(await authenticateToken(a.split("=")[1])).toBeNull();
    expect((await httpClient().post("/api/auth/logout").set("Cookie", a)).status).toBe(200);
    expect((await httpClient().post("/api/auth/logout").set("Cookie", "sdg_token=faux")).status).toBe(200);
    expect((await me(b)).status).toBe(401);
  });

  it("login : des échecs simultanés verrouillent le compte", async () => {
    await seedVisibleEstablishment();
    const u = await createClient();
    const res = await Promise.all(Array.from({ length: 8 }, () => httpClient().post("/api/auth/login").send({ email: u.email, password: "mauvais-mdp" })));
    expect(res.some((r) => r.status === 423)).toBe(true);
    const row = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(row.lockedUntil!.getTime()).toBeGreaterThan(Date.now());
    expect((await httpClient().post("/api/auth/login").send({ email: u.email, password: u.password })).status).toBe(423);
    await prisma.user.update({ where: { id: u.id }, data: { lockedUntil: new Date(Date.now() - 1000) } });
    expect((await httpClient().post("/api/auth/login").send({ email: u.email, password: "mauvais-mdp" })).status).toBe(401);
    expect((await httpClient().post("/api/auth/login").send({ email: u.email, password: u.password })).status).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).failedLoginAttempts).toBe(0);
  });

  it("jetons hashés : absents de toutes les réponses de réservation", async () => {
    const w = await createOwnerA();
    const u = await createClient();
    await prisma.user.update({ where: { id: u.id }, data: { passwordSetupTokenHash: "HASH-SETUP" } });
    const booking = await prisma.booking.create({
      data: {
        establishmentId: w.lodging.id, userId: u.id, startDate: new Date("2030-06-01"), endDate: new Date("2030-06-03"),
        respondBy: new Date(Date.now() + 3_600_000), priceDecisionTokenHash: "HASH-PRIX", extensionTokenHash: "HASH-EXT"
      }
    });
    const check = (r: { text: string }) => {
      for (const s of ["HASH-", "TokenHash", "passwordHash", "$2"]) expect(r.text).not.toContain(s);
    };
    const manager = await createManagerWithLodgings({ email: "m@test.local", lodgingIds: [w.lodging.id] });
    const admin = await createAdmin();
    await prisma.user.update({ where: { id: admin.id }, data: { activeEstablishmentId: w.lodging.id } });
    for (const who of [w.owner, manager, admin]) {
      const agent = await loginCookieClient(who);
      const list = await agent.get("/api/admin/bookings");
      expect(list.body).toHaveLength(1);
      check(list);
      check(await agent.get(`/api/admin/bookings/${booking.id}`));
      check(await agent.get("/api/admin/clients"));
      check(await agent.get("/api/admin/directory"));
      check(await agent.get("/api/admin/establishments"));
    }
    const client = await loginCookieClient(u);
    check(await client.post("/api/bookings").send({ startDate: "2030-07-01", endDate: "2030-07-03" }));
    const owner = await loginCookieClient(w.owner);
    const done = await owner.post(`/api/admin/bookings/${booking.id}/status`).send({ status: "CONFIRMED" });
    expect(done.status).toBe(200);
    check(done);
  });
});
