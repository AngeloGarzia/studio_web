import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/infra/db.js";
import { runComplianceJobs } from "../src/modules/compliance/complianceJobs.js";
import { IcalService, syncFeed } from "../src/modules/ical/ical.service.js";
import { parseIcal } from "../src/modules/ical/icalFormat.js";
import { MailService } from "../src/modules/mail/mail.service.js";
import { PrismaSettingsRepository } from "../src/modules/settings/settings.repository.js";
import { createClient, createOwnerA } from "./factories.js";
import { httpClient, loginCookieClient } from "./http.js";
import { createTestMailSender, getTestMailOutbox } from "./testMail.js";

// fetchIcal réel : seuls le DNS et le transport HTTPS sont remplacés.
const remote = vi.hoisted(() => ({ body: "", hosts: [] as string[], length: 0 }));
vi.mock("node:dns/promises", async (orig) => ({ ...(await orig<object>()), lookup: async () => [{ address: "93.184.216.34", family: 4 }] }));
vi.mock("node:https", async (orig) => {
  const { Readable } = await import("node:stream");
  const { EventEmitter } = await import("node:events");
  return {
    ...(await orig<object>()),
    request: (u: URL, _o: unknown, cb: (r: unknown) => void) => {
      const req = new EventEmitter() as InstanceType<typeof EventEmitter> & { end: () => void };
      req.end = () => {
        remote.hosts.push(u.hostname);
        const buf = Buffer.from(remote.body);
        const res = Object.assign(Readable.from([buf.subarray(0, 50), buf.subarray(50)]), {
          statusCode: 200, headers: { "content-length": String(remote.length || buf.length) }
        });
        setImmediate(() => cb(res));
      };
      return req;
    }
  };
});

const DAY = 86_400_000;
const AIRBNB = "https://www.airbnb.fr/calendar/ical/123.ics?s=secret-airbnb";
const BOOKING = "https://ical.booking.com/v1/export?t=secret-booking";
const day = (n: number) => new Date(Date.UTC(new Date().getUTCFullYear() + 1, 0, 10 + n));
const ics = (n: number) => day(n).toISOString().slice(0, 10).replaceAll("-", "");
const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/ical/${name}.ics`, import.meta.url), "utf8").replace(/\{\{D(\d+)\}\}/g, (_, n) => ics(Number(n))).replace(/\r?\n/g, "\r\n");
const ev = (uid: string, ...lines: string[]) => ["BEGIN:VEVENT", `UID:${uid}`, ...lines, "END:VEVENT"].join("\r\n");
const span = (uid: string, a: number, b: number, s = "Reserved") => ev(uid, `DTSTART;VALUE=DATE:${ics(a)}`, `DTEND;VALUE=DATE:${ics(b)}`, `SUMMARY:${s}`);
const cal = (...events: string[]) => ["BEGIN:VCALENDAR", "VERSION:2.0", ...events, "END:VCALENDAR"].join("\r\n");
const blocks = () => prisma.calendarBlock.findMany({ where: { icalFeedId: { not: null } }, orderBy: { startDate: "asc" } });
const mail = () => new MailService(createTestMailSender(), new PrismaSettingsRepository(prisma));

beforeEach(() => { remote.body = cal(span("u1", 0, 3)); remote.hosts = []; remote.length = 0; process.env.ICAL_ENABLED = "true"; });

async function setup(url = AIRBNB) {
  const w = await createOwnerA();
  const id = w.lodging.id;
  const agent = await loginCookieClient(w.owner);
  const c = await createClient();
  const book = (a: number, b: number) => prisma.booking.create({ data: { establishmentId: id, userId: c.id, startDate: day(a), endDate: day(b), status: "CONFIRMED" } });
  const add = async () => (await agent.post("/api/admin/ical/feeds").send({ url })).body.id as string;
  const sync = (feed: string, body = {}) => agent.post(`/api/admin/ical/feeds/${feed}/sync`).send(body);
  const exportPath = async () => (await agent.post("/api/admin/ical/export")).body.path as string;
  return { w, id, agent, book, add, sync, exportPath };
}

describe("correctif 5 : iCal", () => {
  it("P2 : une synchro réussie rafraîchit le calendrier, sans relance ni masquage ; un échec ne compte pas", async () => {
    const s = await setup();
    const feed = await s.add();
    const row = await prisma.icalFeed.findUniqueOrThrow({ where: { id: feed } });
    const t0 = Date.now();
    await prisma.establishment.update({ where: { id: s.id }, data: { calendarUpdatedAt: new Date(t0 - 40 * DAY), calendarReminderCount: 4, calendarReminderAt: new Date(t0 - 3 * DAY) } });
    const m = mail();
    for (let d = 0; d <= 70; d += 10) {
      const now = new Date(t0 + d * DAY);
      await syncFeed(m, row, now);
      await runComplianceJobs(m, new Date(+now + 1000));
    }
    expect(await prisma.establishment.findUniqueOrThrow({ where: { id: s.id } })).toMatchObject({ publicationStatus: "PUBLISHED", calendarReminderCount: 0, calendarUpdatedAt: new Date(t0 + 70 * DAY) });
    expect(getTestMailOutbox()).toHaveLength(0);
    remote.body = "nope";
    await syncFeed(m, row, new Date(t0 + 80 * DAY));
    expect((await prisma.establishment.findUniqueOrThrow({ where: { id: s.id } })).calendarUpdatedAt).toEqual(new Date(t0 + 70 * DAY));
  });

  for (const [name, url, host] of [["airbnb", AIRBNB, "www.airbnb.fr"], ["booking", BOOKING, "ical.booking.com"]] as const) {
    it(`écho ${name} fusionné (deux séjours et un blocage manuel) : ni conflit ni bloc, le reste est importé`, async () => {
      const s = await setup(url);
      await s.book(0, 2);
      await s.book(2, 4);
      await prisma.calendarBlock.create({ data: { establishmentId: s.id, startDate: day(4), endDate: day(6), reason: "travaux" } });
      await s.exportPath();
      remote.body = fixture(name);
      await s.add();
      expect(remote.hosts).toEqual([host]);
      expect(await blocks()).toMatchObject([{ startDate: day(20), endDate: day(24) }]);
      expect(await prisma.icalConflict.count()).toBe(0);
      expect(getTestMailOutbox()).toHaveLength(0);
    });
  }

  it("écho prolongé : seules les nuits en trop sont bloquées ; un chevauchement partiel reste un conflit", async () => {
    const s = await setup(BOOKING);
    await s.book(0, 3);
    await s.book(10, 14);
    await s.exportPath();
    remote.body = cal(span("a", 0, 5, "CLOSED - Not available"), span("b", 12, 16, "CLOSED - Not available"));
    await s.add();
    expect(await blocks()).toMatchObject([{ startDate: day(3), endDate: day(5) }, { startDate: day(12), endDate: day(16) }]);
    expect(await prisma.icalConflict.findMany()).toMatchObject([{ startDate: day(12) }]);
  });

  it("flux vide, tronqué ou amputé : aucun bloc libéré, alerte unique, libération seulement confirmée", async () => {
    const s = await setup();
    remote.body = cal(span("a", 0, 2), span("b", 5, 7), span("c", 10, 12), span("d", 15, 17));
    const feed = await s.add();
    const full = remote.body;
    remote.body = full.slice(0, full.indexOf("UID:b"));
    expect((await s.sync(feed)).body.lastError).toBe("ICAL_INVALID");
    remote.body = full;
    remote.length = 99999;
    expect((await s.sync(feed)).body.lastError).toBe("ICAL_TRUNCATED");
    expect(getTestMailOutbox()).toHaveLength(2);
    remote.length = 0;
    remote.body = cal(span("a", 0, 2));
    expect((await s.sync(feed)).body.lastError).toBe("ICAL_SUSPICIOUS");
    remote.body = cal();
    expect((await s.sync(feed)).body.lastError).toBe("ICAL_SUSPICIOUS");
    const held = (await s.sync(feed)).body.release.id;
    expect(await blocks()).toHaveLength(4);
    expect(getTestMailOutbox().slice(2).map((m) => m.to[0]!.email).sort()).toEqual(["admin-test@example.test", s.w.owner.email]);
    expect((await s.sync(feed, { acceptRelease: held })).body.lastError).toBeNull();
    expect(await blocks()).toHaveLength(0);
    expect((await s.sync(feed)).body.lastError).toBeNull();
  });

  it("flux tronqué : une seule alerte par e-mail, aucun bloc libéré", async () => {
    const s = await setup();
    const feed = await s.add();
    remote.body = cal(span("u1", 0, 3)).replace("END:VCALENDAR", "");
    expect((await s.sync(feed)).body.lastError).toBe("ICAL_INVALID");
    remote.body = cal(span("u1", 0, 3));
    remote.length = 99999;
    expect((await s.sync(feed)).body.lastError).toBe("ICAL_TRUNCATED");
    expect(await blocks()).toHaveLength(1);
    expect(getTestMailOutbox().map((m) => m.to[0]!.email).sort()).toEqual(["admin-test@example.test", s.w.owner.email]);
  });

  it("export : blocages manuels inclus sans motif, blocs importés exclus", async () => {
    const s = await setup();
    await s.add();
    await prisma.calendarBlock.create({ data: { establishmentId: s.id, startDate: day(8), endDate: day(9), reason: "motif-prive" } });
    const res = await httpClient().get(await s.exportPath());
    expect(res.text).toContain(`DTSTART;VALUE=DATE:${ics(8)}`);
    expect(res.text).toContain(`DTEND;VALUE=DATE:${ics(9)}`);
    expect(res.text).not.toContain("motif-prive");
    expect(res.text.match(/BEGIN:VEVENT/g)).toHaveLength(1);
  });

  it("dates et fuseaux : instants UTC et TZID ramenés au jour de Paris", () => {
    const now = new Date("2027-01-01T00:00:00Z");
    const out = parseIcal(cal(
      ev("utc", "DTSTART:20270709T220000Z", "DTEND:20270711T220000Z"),
      ev("tz", "DTSTART;TZID=America/New_York:20270801T200000", "DTEND;TZID=America/New_York:20270803T200000"),
      ev("float", "DTSTART:20270901T160000", "DTEND:20270903T100000"),
      ev("dur", "DTSTART;VALUE=DATE:20271001", "DURATION:P3D")
    ), now).map((e) => [e.start.toISOString().slice(0, 10), e.end.toISOString().slice(0, 10)]);
    expect(out).toEqual([["2027-07-10", "2027-07-12"], ["2027-08-02", "2027-08-04"], ["2027-09-01", "2027-09-03"], ["2027-10-01", "2027-10-04"]]);
    // 23h30 UTC le 9 = 0h30 à Paris le 10 : un séjour fini le 10 est passé.
    expect(parseIcal(cal(ev("x", "DTSTART;VALUE=DATE:20270108", "DTEND;VALUE=DATE:20270110")), new Date("2027-01-09T23:30:00Z"))).toHaveLength(0);
  });

  it("RRULE développée ou signalée sans rejeter le flux ; durée d’événement bornée", () => {
    const now = new Date("2027-01-01T00:00:00Z");
    const warnings = new Set<"ICAL_RRULE_PARTIAL" | "ICAL_SPAN_CAPPED">();
    const out = parseIcal(cal(
      ev("w", "DTSTART;VALUE=DATE:20270201", "DTEND;VALUE=DATE:20270203", "RRULE:FREQ=WEEKLY;COUNT=4", "EXDATE;VALUE=DATE:20270208"),
      ev("odd", "DTSTART;VALUE=DATE:20270401", "DTEND;VALUE=DATE:20270402", "RRULE:FREQ=MONTHLY;BYSETPOS=-1;BYDAY=MO,TU"),
      ev("long", "DTSTART;VALUE=DATE:20270501", "DTEND;VALUE=DATE:99991231"),
      ev("forever", "DTSTART;VALUE=DATE:19900101", "DTEND;VALUE=DATE:19900102", "RRULE:FREQ=DAILY")
    ), now, warnings);
    const starts = out.map((e) => e.start.toISOString().slice(0, 10));
    expect(starts).toEqual(expect.arrayContaining(["2027-02-01", "2027-02-15", "2027-02-22", "2027-04-01", "2027-05-01"]));
    expect(out.length).toBeLessThanOrEqual(2000);
    for (const e of out) expect(+e.end - +e.start).toBeLessThanOrEqual(366 * DAY);
    expect([...warnings].sort()).toEqual(["ICAL_RRULE_PARTIAL", "ICAL_SPAN_CAPPED"]);
  });

  it("URL d’import chiffrée en base, doublon détecté, ancienne URL en clair chiffrée à la synchro", async () => {
    const s = await setup();
    await s.add();
    const dump = JSON.stringify(await prisma.$queryRawUnsafe('SELECT * FROM "IcalFeed"'));
    expect(dump).not.toContain("secret-airbnb");
    expect((await s.agent.post("/api/admin/ical/feeds").send({ url: AIRBNB })).status).toBe(409);
    const legacy = await prisma.icalFeed.create({ data: { establishmentId: s.id, url: BOOKING, provider: "Booking" } });
    await new IcalService(mail()).sync(s.id, legacy.id);
    const after = await prisma.icalFeed.findUniqueOrThrow({ where: { id: legacy.id } });
    expect(after.url).not.toContain("secret-booking");
    expect(after.lastError).toBeNull();
  });
});
