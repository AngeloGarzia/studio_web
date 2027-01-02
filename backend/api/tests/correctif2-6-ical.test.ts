import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/infra/db.js";
import { runComplianceJobs } from "../src/modules/compliance/complianceJobs.js";
import { exportUid } from "../src/modules/ical/icalFormat.js";
import { syncDueFeeds, syncFeed } from "../src/modules/ical/ical.service.js";
import { settleDispatches } from "../src/modules/mail/mailOutbox.js";
import { MailService } from "../src/modules/mail/mail.service.js";
import { PrismaSettingsRepository } from "../src/modules/settings/settings.repository.js";
import { createAdmin, createClient, createOwnerA, createOwnerB } from "./factories.js";
import { loginCookieClient } from "./http.js";
import { createTestMailSender, getTestMailOutbox } from "./testMail.js";

const remote = vi.hoisted(() => ({ body: "", calls: 0 }));
vi.mock("../src/modules/ical/icalFetch.js", async (orig) => ({
  ...(await orig<object>()),
  fetchIcal: async () => { remote.calls++; return remote.body; }
}));

const DAY = 86_400_000;
const ADMIN = "admin-test@example.test";
const URL_A = "https://www.airbnb.fr/calendar/ical/123.ics?s=secret";
const day = (n: number) => new Date(Date.UTC(new Date().getUTCFullYear() + 1, 3, 10 + n));
const ics = (n: number) => day(n).toISOString().slice(0, 10).replaceAll("-", "");
const cal = (...events: Array<[string, number, number, string?]>) =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", ...events.flatMap(([uid, a, b, s]) => ["BEGIN:VEVENT", `UID:${uid}`, `DTSTART;VALUE=DATE:${ics(a)}`, `DTEND;VALUE=DATE:${ics(b)}`, `SUMMARY:${s ?? "Reserved"}`, "END:VEVENT"]), "END:VCALENDAR"].join("\r\n");
const blocks = () => prisma.calendarBlock.findMany({ where: { icalFeedId: { not: null } }, orderBy: { startDate: "asc" } });
const mail = () => new MailService(createTestMailSender(), new PrismaSettingsRepository(prisma));
const mails = async (to: string) => { await settleDispatches(); return getTestMailOutbox().filter((m) => m.to[0]!.email === to); };
const lodging = (id: string) => prisma.establishment.findUniqueOrThrow({ where: { id } });

beforeEach(() => { remote.body = cal(["u1", 0, 3]); remote.calls = 0; process.env.ICAL_ENABLED = "true"; });
afterEach(() => { delete process.env.ICAL_ENABLED; });

async function setup() {
  const w = await createOwnerA();
  const id = w.lodging.id;
  const agent = await loginCookieClient(w.owner);
  const c = await createClient();
  const book = (a: number, b: number) => prisma.booking.create({ data: { establishmentId: id, userId: c.id, startDate: day(a), endDate: day(b), status: "CONFIRMED" } });
  const add = async () => (await agent.post("/api/admin/ical/feeds").send({ url: URL_A })).body;
  const sync = async (feed: string, body = {}) => (await agent.post(`/api/admin/ical/feeds/${feed}/sync`).send(body)).body;
  const at = async (feed: string, now: Date) => syncFeed(mail(), await prisma.icalFeed.findUniqueOrThrow({ where: { id: feed } }), now);
  const old = new Date(Date.now() - 10 * DAY);
  const age = () => prisma.establishment.update({ where: { id }, data: { calendarUpdatedAt: old } });
  return { w, id, agent, book, add, sync, at, old, age };
}

describe("6 : interrupteur iCal", () => {
  it("fermé par défaut : créations refusées au propriétaire, existant gérable, l’admin peut essayer", async () => {
    delete process.env.ICAL_ENABLED;
    const s = await setup();
    const feed = await prisma.icalFeed.create({ data: { establishmentId: s.id, url: URL_A, provider: "Airbnb" } });
    const extra = await prisma.icalFeed.create({
      data: { establishmentId: s.id, url: "https://ical.booking.com/v1/export?t=x", provider: "Booking" }
    });
    await prisma.icalExport.create({ data: { establishmentId: s.id, tokenHash: "x".repeat(64) } });
    const overview = (await s.agent.get("/api/admin/ical")).body;
    expect(overview).toMatchObject({ enabled: false, trial: false });
    expect(overview.feeds.map((f: { id: string }) => f.id).sort()).toEqual([feed.id, extra.id].sort());
    expect(overview.exportCreatedAt).not.toBeNull();
    for (const r of [
      await s.agent.post("/api/admin/ical/feeds").send({ url: URL_A }),
      await s.agent.post(`/api/admin/ical/feeds/${feed.id}/sync`),
      await s.agent.post(`/api/admin/ical/feeds/${feed.id}/sync`).send({ acceptRelease: true }),
      await s.agent.post("/api/admin/ical/export")
    ]) expect([r.status, r.body.error]).toEqual([403, "ICAL_DISABLED"]);
    expect(remote.calls).toBe(0);
    expect((await s.agent.delete(`/api/admin/ical/feeds/${extra.id}`)).status).toBe(200);
    expect((await s.agent.delete("/api/admin/ical/export")).status).toBe(200);
    const a = await createAdmin();
    await prisma.user.update({ where: { id: a.id }, data: { activeEstablishmentId: s.id } });
    const admin = await loginCookieClient(a);
    expect((await admin.get("/api/admin/ical")).body).toMatchObject({ enabled: true, trial: true });
    expect((await admin.post(`/api/admin/ical/feeds/${feed.id}/sync`)).body.lastError).toBeNull();
    expect(await blocks()).toHaveLength(1);
    process.env.ICAL_ENABLED = "true";
    expect((await s.agent.get("/api/admin/ical")).body).toMatchObject({ enabled: true, trial: false });
  });
});

describe("6 : garde-fous iCal", () => {
  it("annulation après écho : l’écho résiduel puis sa disparition ne suspendent rien", async () => {
    const s = await setup();
    const b = await s.book(0, 3);
    remote.body = cal(["echo", 0, 3, "Airbnb (Not available)"]);
    const { id } = await s.add();
    expect(await blocks()).toHaveLength(0);
    await prisma.booking.update({ where: { id: b.id }, data: { status: "CANCELLED" } });
    expect((await s.sync(id)).lastError).toBeNull();
    remote.body = cal();
    expect((await s.sync(id)).lastError).toBeNull();
    expect(await blocks()).toHaveLength(0);
    expect(await mails(ADMIN)).toHaveLength(0);
  });

  it("annulation après écho fusionné : les nuits restantes ne comptent pas comme perdues", async () => {
    const s = await setup();
    const b = await s.book(2, 5);
    remote.body = cal(["echo", 0, 5, "Airbnb (Not available)"]);
    const { id } = await s.add();
    expect(await blocks()).toMatchObject([{ startDate: day(0), endDate: day(2) }]);
    await prisma.booking.update({ where: { id: b.id }, data: { status: "CANCELLED" } });
    expect((await s.sync(id)).lastError).toBeNull();
    remote.body = cal(["echo", 0, 2, "Airbnb (Not available)"]);
    expect((await s.sync(id)).lastError).toBeNull();
    expect(await blocks()).toMatchObject([{ startDate: day(0), endDate: day(2) }]);
  });

  it("libération partielle mesurée en nuits : un long bloc perdu suspend, un court passe", async () => {
    const s = await setup();
    remote.body = cal(["long", 0, 20], ["a", 30, 32], ["b", 40, 42]);
    const { id } = await s.add();
    remote.body = cal(["long", 0, 20], ["a", 30, 32]);
    expect((await s.sync(id)).lastError).toBeNull();
    remote.body = cal(["a", 30, 32]);
    expect((await s.sync(id)).lastError).toBe("ICAL_SUSPICIOUS");
    expect(await blocks()).toHaveLength(2);
  });

  it("raccourcissement à UID constant : gardé au-delà de la moitié", async () => {
    const s = await setup();
    remote.body = cal(["u", 0, 20]);
    const { id } = await s.add();
    remote.body = cal(["u", 0, 18]);
    expect((await s.sync(id)).lastError).toBeNull();
    remote.body = cal(["u", 0, 2]);
    expect((await s.sync(id)).lastError).toBe("ICAL_SUSPICIOUS");
    expect(await blocks()).toMatchObject([{ endDate: day(18) }]);
  });

  it("confirmation appliquée à l’instantané vu, sans relecture ; instantané périmé refusé", async () => {
    const s = await setup();
    remote.body = cal(["a", 0, 2], ["b", 10, 30]);
    const { id } = await s.add();
    remote.body = cal();
    const first = await s.sync(id);
    remote.body = cal(["a", 0, 2]);
    const second = await s.sync(id);
    expect(second.release).toMatchObject({ nights: 20, ranges: [{ startDate: day(10).toISOString().slice(0, 10), endDate: day(30).toISOString().slice(0, 10) }] });
    expect((await s.sync(id, { acceptRelease: true })).error).toBe("ICAL_SNAPSHOT_CHANGED");
    expect((await s.sync(id, { acceptRelease: first.release.id })).error).toBe("ICAL_SNAPSHOT_CHANGED");
    remote.body = cal();
    const calls = remote.calls;
    expect((await s.sync(id, { acceptRelease: second.release.id })).lastError).toBeNull();
    expect(remote.calls).toBe(calls);
    expect(await blocks()).toMatchObject([{ startDate: day(0), endDate: day(2) }]);
  });

  it("un instantané devenu inexact est remplacé, puis confirmable", async () => {
    const s = await setup();
    remote.body = cal(["a", 0, 10]);
    const { id } = await s.add();
    remote.body = cal();
    const first = (await s.sync(id)).release;
    await prisma.calendarBlock.create({ data: { establishmentId: s.id, startDate: day(0), endDate: day(2) } });
    expect((await s.sync(id, { acceptRelease: first.id })).error).toBe("ICAL_SNAPSHOT_CHANGED");
    const next = (await s.agent.get("/api/admin/ical")).body.feeds[0].release;
    expect(next.nights).toBe(8);
    expect((await s.sync(id, { acceptRelease: next.id })).lastError).toBeNull();
    expect(await blocks()).toHaveLength(0);
  });

  it("suspension longue : alerte répétée chaque semaine, P2 ni relancée ni masquée", async () => {
    const s = await setup();
    const { id } = await s.add();
    remote.body = cal();
    const t0 = Date.now();
    for (let d = 0; d <= 45; d += 1) {
      const now = new Date(t0 + d * DAY);
      await s.at(id, now);
      await runComplianceJobs(mail(), new Date(+now + 1000));
    }
    expect(await lodging(s.id)).toMatchObject({ publicationStatus: "PUBLISHED", calendarReminderCount: 0 });
    const sent = await mails(s.w.owner.email);
    expect(sent.length).toBe(7);
    expect(sent.every((m) => m.subject.includes("suspendue"))).toBe(true);
  });

  it("première synchro illisible : l’admin est alerté une fois", async () => {
    const s = await setup();
    remote.body = "<html/>";
    const f = await s.add();
    expect(f.lastError).toBe("ICAL_INVALID");
    await s.sync(f.id);
    expect(await mails(ADMIN)).toHaveLength(1);
  });

  it("flux vide, flux partagé ou écho d’un autre logement : P2 n’est pas rafraîchie", async () => {
    const s = await setup();
    remote.body = cal();
    await s.age();
    const { id } = await s.add();
    expect((await lodging(s.id)).calendarUpdatedAt).toEqual(s.old);

    const other = await createOwnerB();
    const c = await createClient("z@test.local");
    const foreign = await prisma.booking.create({ data: { establishmentId: other.lodging.id, userId: c.id, startDate: day(5), endDate: day(8), status: "CONFIRMED" } });
    remote.body = cal(["u1", 0, 3], [exportUid(foreign.id), 5, 8, "Indisponible"]);
    expect((await s.sync(id)).lastError).toBe("ICAL_OTHER_LODGING");
    expect((await lodging(s.id)).calendarUpdatedAt).toEqual(s.old);

    remote.body = cal(["u1", 0, 3]);
    const b = await loginCookieClient(other.owner);
    expect((await b.post("/api/admin/ical/feeds").send({ url: URL_A })).body.lastError).toBe("ICAL_OTHER_LODGING");
    await syncDueFeeds(mail(), new Date(Date.now() + DAY));
    expect((await lodging(s.id)).calendarUpdatedAt).toEqual(s.old);
    await prisma.icalFeed.deleteMany({ where: { establishmentId: other.lodging.id } });
    expect((await s.sync(id)).lastError).toBeNull();
    expect((await lodging(s.id)).calendarUpdatedAt).not.toEqual(s.old);
  });
});
