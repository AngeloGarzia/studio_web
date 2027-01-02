import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/infra/db.js";
import { MailService } from "../src/modules/mail/mail.service.js";
import { PrismaSettingsRepository } from "../src/modules/settings/settings.repository.js";
import { createAdmin, createClient, createManagerWithLodgings, createOwnerA, createOwnerB } from "./factories.js";
import { httpClient, loginCookieClient } from "./http.js";
import { createTestMailSender, getTestMailOutbox } from "./testMail.js";

const remote = vi.hoisted(() => ({ body: "", fail: "" }));
vi.mock("../src/modules/ical/icalFetch.js", async (orig) => {
  const real = await orig<typeof import("../src/modules/ical/icalFetch.js")>();
  return { ...real, fetchIcal: async () => { if (remote.fail) throw new real.IcalError(remote.fail); return remote.body; } };
});

const URL_A = "https://www.airbnb.fr/calendar/ical/123.ics?s=secret-airbnb";
const day = (n: number) => new Date(Date.UTC(new Date().getUTCFullYear() + 1, 0, 10 + n));
const ymd = (n: number) => day(n).toISOString().slice(0, 10);
const ics = (n: number) => ymd(n).replaceAll("-", "");
const cal = (...events: Array<[string, number, number, string?]>) =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", ...events.flatMap(([uid, a, b, s]) => ["BEGIN:VEVENT", `UID:${uid}`, `DTSTART;VALUE=DATE:${ics(a)}`, `DTEND;VALUE=DATE:${ics(b)}`, `SUMMARY:${s ?? "Reserved"}`, "DESCRIPTION:Phone 0612", "END:VEVENT"]), "END:VCALENDAR"].join("\r\n");
const blocks = () => prisma.calendarBlock.findMany({ orderBy: { startDate: "asc" } });
const mod = () => import("../src/modules/ical/ical.service.js");

beforeEach(() => { remote.body = cal(["u1", 0, 3]); remote.fail = ""; process.env.ICAL_ENABLED = "true"; });

async function setup() {
  const w = await createOwnerA();
  const agent = await loginCookieClient(w.owner);
  const add = () => agent.post("/api/admin/ical/feeds").send({ url: URL_A });
  return { w, agent, add, id: w.lodging.id };
}

describe("lot7 import", () => {
  it("P3 : importe les dates occupées, affiche la dernière synchro et masque l’URL", async () => {
    const { agent, add } = await setup();
    const res = await add();
    expect(res.status).toBe(201);
    expect(res.text).not.toContain("secret-airbnb");
    const [b] = await blocks();
    expect(b).toMatchObject({ startDate: day(0), endDate: day(3) });
    expect(JSON.stringify(b)).not.toContain("0612");
    const view = await agent.get("/api/admin/ical");
    expect(view.body.feeds[0]).toMatchObject({ provider: "Airbnb", lastError: null, blocks: 1 });
    expect(view.body.feeds[0].lastSyncAt).toBeTruthy();
    expect((await add()).status).toBe(409);
  });

  it("réimport idempotent, mise à jour et suppression d’un bloc retiré du flux", async () => {
    remote.body = cal(["u1", 0, 3], ["u2", 10, 12]);
    const { agent, add } = await setup();
    const feed = (await add()).body.id;
    const before = await blocks();
    await Promise.all([agent.post(`/api/admin/ical/feeds/${feed}/sync`), agent.post(`/api/admin/ical/feeds/${feed}/sync`)]);
    expect((await blocks()).map((b) => b.id)).toEqual(before.map((b) => b.id));
    remote.body = cal(["u1", 0, 4]);
    await agent.post(`/api/admin/ical/feeds/${feed}/sync`);
    expect(await blocks()).toMatchObject([{ id: before[0]!.id, endDate: day(4) }]);
    expect((await agent.delete(`/api/admin/ical/feeds/${feed}`)).status).toBe(200);
    expect(await blocks()).toHaveLength(0);
  });

  it("une erreur ou un flux invalide est visible et conserve les blocs ; la synchro périodique reprend", async () => {
    const { agent, add } = await setup();
    const feed = (await add()).body.id;
    remote.fail = "ICAL_TIMEOUT";
    await agent.post(`/api/admin/ical/feeds/${feed}/sync`);
    expect((await agent.get("/api/admin/ical")).body.feeds[0].lastError).toBe("ICAL_TIMEOUT");
    remote.fail = "";
    remote.body = "<html>maintenance</html>";
    await agent.post(`/api/admin/ical/feeds/${feed}/sync`);
    expect((await agent.get("/api/admin/ical")).body.feeds[0].lastError).toBe("ICAL_INVALID");
    expect(await blocks()).toHaveLength(1);
    remote.body = cal(["u1", 0, 3], ["u3", 20, 22]);
    const { syncDueFeeds } = await mod();
    const mail = new MailService(createTestMailSender(), new PrismaSettingsRepository(prisma));
    await syncDueFeeds(mail, new Date());
    expect(await blocks()).toHaveLength(1);
    await syncDueFeeds(mail, new Date(Date.now() + 2 * 3_600_000));
    expect(await blocks()).toHaveLength(2);
    expect((await agent.get("/api/admin/ical")).body.feeds[0].lastError).toBeNull();
  });

  it("un bloc importé ne se retire pas à la main et les flux d’un autre logement sont inaccessibles", async () => {
    const { agent, add } = await setup();
    const feed = (await add()).body.id;
    const [b] = await blocks();
    expect((await agent.delete(`/api/admin/blocks/${b!.id}`)).body.error).toBe("ICAL_BLOCK");
    expect((await agent.post("/api/admin/blocks/unblock-day").send({ day: ymd(1) })).body.error).toBe("ICAL_BLOCK");
    expect((await agent.post("/api/admin/blocks/clear").send({ startDate: ymd(0), endDate: ymd(5) })).body.error).toBe("ICAL_BLOCK");
    expect(await blocks()).toHaveLength(1);
    const other = await loginCookieClient(await createOwnerB().then((o) => o.owner));
    expect((await other.post(`/api/admin/ical/feeds/${feed}/sync`)).status).toBe(404);
    expect((await other.delete(`/api/admin/ical/feeds/${feed}`)).status).toBe(404);
    expect((await other.get("/api/admin/ical")).body.feeds).toHaveLength(0);
  });

  it("gestionnaire et client ne gèrent pas les flux", async () => {
    const { id } = await setup();
    for (const u of [await createManagerWithLodgings({ email: "m@test.local", lodgingIds: [id] }), await createClient()]) {
      const a = await loginCookieClient(u);
      expect((await a.get("/api/admin/ical")).status).toBe(403);
      expect((await a.post("/api/admin/ical/feeds").send({ url: URL_A })).status).toBe(403);
      expect((await a.post("/api/admin/ical/export")).status).toBe(403);
    }
  });
});

describe("lot7 conflits", () => {
  it("R7 : une date importée bloque demande, confirmation et prolongation ; PENDING ne bloque pas", async () => {
    const { agent, add, id } = await setup();
    const c = await createClient();
    const client = await loginCookieClient(c);
    const pending = await client.post("/api/bookings").send({ startDate: ymd(1), endDate: ymd(2) });
    expect(pending.status).toBe(200);
    const stay = await prisma.booking.create({ data: { establishmentId: id, userId: c.id, startDate: day(-3), endDate: day(0), status: "CONFIRMED", agreedPriceCents: 1000 } });
    await add();
    expect(await blocks()).toHaveLength(1);
    expect((await client.post("/api/bookings").send({ startDate: ymd(2), endDate: ymd(4) })).status).toBe(409);
    expect((await agent.post(`/api/admin/bookings/${pending.body.id}/status`).send({ status: "CONFIRMED" })).status).toBe(409);
    expect((await agent.post("/api/admin/bookings").send({ startDate: ymd(0), endDate: ymd(2), clientId: c.id })).status).toBe(409);
    expect((await agent.patch(`/api/admin/bookings/${stay.id}`).send({ startDate: ymd(-3), endDate: ymd(1), extensionPriceCents: 500 })).status).toBe(409);
    expect((await prisma.booking.findUniqueOrThrow({ where: { id: pending.body.id } })).status).toBe("PENDING");
    expect((await agent.get("/api/admin/ical")).body.conflicts).toHaveLength(0);
    expect((await client.post("/api/bookings").send({ startDate: ymd(30), endDate: ymd(32) })).status).toBe(200);
    expect((await client.post("/api/bookings").send({ startDate: ymd(30), endDate: ymd(32) })).status).toBe(200);
  });

  it("conflit avec une réservation confirmée : alerte unique propriétaire et admin, aucune annulation", async () => {
    const { w, agent, add, id } = await setup();
    const c = await createClient();
    const b = await prisma.booking.create({ data: { establishmentId: id, userId: c.id, startDate: day(1), endDate: day(5), status: "CONFIRMED" } });
    const feed = (await add()).body.id;
    await agent.post(`/api/admin/ical/feeds/${feed}/sync`);
    expect((await prisma.booking.findUniqueOrThrow({ where: { id: b.id } })).status).toBe("CONFIRMED");
    expect(getTestMailOutbox().map((m) => m.to[0]!.email).sort()).toEqual(["admin-test@example.test", w.owner.email]);
    expect((await agent.get("/api/admin/ical")).body.conflicts).toHaveLength(1);
    const admin = await loginCookieClient(await createAdmin());
    expect((await admin.get("/api/admin/ical-conflicts")).body).toMatchObject([{ lodgingName: "Logement A", provider: "Airbnb" }]);
    expect((await agent.get("/api/admin/ical-conflicts")).status).toBe(403);
    remote.body = cal();
    const held = await agent.post(`/api/admin/ical/feeds/${feed}/sync`);
    await agent.post(`/api/admin/ical/feeds/${feed}/sync`).send({ acceptRelease: held.body.release.id });
    expect((await admin.get("/api/admin/ical-conflicts")).body).toHaveLength(0);
  });

  it("l’écho Airbnb d’une réservation exportée n’est pas un conflit", async () => {
    const { agent, add, id } = await setup();
    const c = await createClient();
    await prisma.booking.create({ data: { establishmentId: id, userId: c.id, startDate: day(0), endDate: day(3), status: "CONFIRMED" } });
    remote.body = cal(["echo", 0, 3, "Airbnb (Not available)"]);
    await add();
    expect(await blocks()).toHaveLength(0);
    expect((await agent.get("/api/admin/ical")).body.conflicts).toHaveLength(0);
  });
});

describe("lot7 export", () => {
  it("exporte les seules dates confirmées, sans donnée personnelle, avec jeton hashé et révocable", async () => {
    const { agent, add, id } = await setup();
    remote.body = cal(["u1", 40, 42]);
    await add();
    const c = await createClient("prive@test.local");
    await prisma.user.update({ where: { id: c.id }, data: { profileName: "Jeanne Secrète", phone: "0699887766" } });
    const b = await prisma.booking.create({ data: { establishmentId: id, userId: c.id, startDate: day(0), endDate: day(3), status: "CONFIRMED", notes: "note-privee", agreedPriceCents: 98765 } });
    await prisma.booking.create({ data: { establishmentId: id, userId: c.id, startDate: day(10), endDate: day(12), status: "PENDING" } });
    await prisma.booking.create({ data: { establishmentId: id, userId: c.id, startDate: day(20), endDate: day(22), status: "CANCELLED" } });
    const path = (await agent.post("/api/admin/ical/export")).body.path as string;
    const token = /([a-f0-9]{64})/.exec(path)![1]!;
    const res = await httpClient().get(path);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/calendar");
    expect(res.text).toContain(`DTSTART;VALUE=DATE:${ics(0)}`);
    expect(res.text).toContain(`DTEND;VALUE=DATE:${ics(3)}`);
    expect(res.text.match(/BEGIN:VEVENT/g)).toHaveLength(1);
    for (const s of ["prive", "Jeanne", "0699887766", "98765", b.id, c.id, id, "owner-a", "Logement A"]) expect(res.text).not.toContain(s);
    const dump = JSON.stringify(await prisma.$queryRawUnsafe('SELECT * FROM "IcalExport"'));
    expect(dump).not.toContain(token);
    expect((await agent.get("/api/admin/ical")).text).not.toContain(token);
    expect(JSON.stringify(await prisma.accessLog.findMany())).not.toContain(token);
    const next = (await agent.post("/api/admin/ical/export")).body.path as string;
    expect((await httpClient().get(path)).status).toBe(404);
    expect((await httpClient().get(next)).status).toBe(200);
    await agent.delete("/api/admin/ical/export");
    expect((await httpClient().get(next)).status).toBe(404);
    expect((await httpClient().get("/api/public/ical/abc.ics")).status).toBe(404);
  });
});

describe("lot7 sécurité", () => {
  it("refuse les URL malveillantes", async () => {
    const { agent } = await setup();
    for (const url of [
      "http://www.airbnb.fr/calendar/ical/1.ics", "https://127.0.0.1/a.ics", "https://169.254.169.254/latest/meta-data", "https://[::1]/a.ics",
      "https://localhost/a.ics", "file:///etc/passwd", "https://www.airbnb.fr.evil.test/a.ics", "https://evilairbnb.fr/a.ics",
      "https://user:pw@www.airbnb.fr/a.ics", "https://www.airbnb.fr:8443/a.ics", "https://www.airbnb.fr@evil.test/a.ics", "https://airbnb.evil/a.ics", "pas une url"
    ]) {
      const res = await agent.post("/api/admin/ical/feeds").send({ url });
      expect(res.status, url).toBe(400);
    }
    expect((await agent.post("/api/admin/ical/feeds").send({ url: "https://admin.booking.com/hotel/hoteladmin/ical.html?t=abc" })).status).toBe(201);
  });

  it("refuse les adresses internes résolues et borne taille et délai", async () => {
    const real = await vi.importActual<typeof import("../src/modules/ical/icalFetch.js")>("../src/modules/ical/icalFetch.js");
    for (const ip of ["127.0.0.1", "10.0.0.1", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "64:ff9b::a00:1"]) {
      expect(real.isPublicAddress(ip), ip).toBe(false);
    }
    expect(real.isPublicAddress("93.184.216.34")).toBe(true);
    expect(real.isPublicAddress("2606:4700::1111")).toBe(true);
    await expect(real.fetchIcal(URL_A, { lookup: async () => [{ address: "10.0.0.5", family: 4 }] })).rejects.toThrow("ICAL_FORBIDDEN_ADDRESS");
    await expect(real.fetchIcal(URL_A, { lookup: () => new Promise(() => {}), timeoutMs: 50 })).rejects.toThrow("ICAL_TIMEOUT");
    const { Readable } = await import("node:stream");
    await expect(real.readBounded(Readable.from([Buffer.alloc(600), Buffer.alloc(600)]), 1000)).rejects.toThrow("ICAL_TOO_LARGE");
  });
});
