import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/infra/db.js";
import { runComplianceJobs } from "../src/modules/compliance/complianceJobs.js";
import { syncDueFeeds, syncFeed } from "../src/modules/ical/ical.service.js";
import { settleDispatches } from "../src/modules/mail/mailOutbox.js";
import { MailService } from "../src/modules/mail/mail.service.js";
import { PrismaSettingsRepository } from "../src/modules/settings/settings.repository.js";
import { createAdmin, createOwnerA, createOwnerB } from "./factories.js";
import { loginCookieClient } from "./http.js";
import { createTestMailSender, getTestMailOutbox } from "./testMail.js";

const remote = vi.hoisted(() => ({ body: "", calls: 0 }));
vi.mock("../src/modules/ical/icalFetch.js", async (orig) => ({
  ...(await orig<object>()),
  fetchIcal: async () => { remote.calls++; return remote.body; }
}));

const DAY = 86_400_000;
const URL_A = "https://www.airbnb.fr/calendar/ical/123.ics?s=secret";
const URL_B = "https://ical.booking.com/v1/export?t=secret-booking";
const day = (n: number) => new Date(Date.UTC(new Date().getUTCFullYear() + 1, 3, 10 + n));
const ics = (n: number) => day(n).toISOString().slice(0, 10).replaceAll("-", "");
const cal = (...events: Array<[string, number, number, string?]>) =>
  ["BEGIN:VCALENDAR", "VERSION:2.0", ...events.flatMap(([uid, a, b, s]) => ["BEGIN:VEVENT", `UID:${uid}`, `DTSTART;VALUE=DATE:${ics(a)}`, `DTEND;VALUE=DATE:${ics(b)}`, `SUMMARY:${s ?? "Reserved"}`, "END:VEVENT"]), "END:VCALENDAR"].join("\r\n");
const blocks = (establishmentId?: string) =>
  prisma.calendarBlock.findMany({ where: { icalFeedId: { not: null }, ...(establishmentId ? { establishmentId } : {}) }, orderBy: { startDate: "asc" } });
const mail = () => new MailService(createTestMailSender(), new PrismaSettingsRepository(prisma));
const lodging = (id: string) => prisma.establishment.findUniqueOrThrow({ where: { id } });

beforeEach(() => { remote.body = cal(["u1", 0, 3]); remote.calls = 0; process.env.ICAL_ENABLED = "true"; });
afterEach(() => { delete process.env.ICAL_ENABLED; });

async function setup() {
  const w = await createOwnerA();
  const id = w.lodging.id;
  const agent = await loginCookieClient(w.owner);
  const add = async (url = URL_A) => (await agent.post("/api/admin/ical/feeds").send({ url })).body;
  const sync = async (feed: string, body = {}) => agent.post(`/api/admin/ical/feeds/${feed}/sync`).send(body);
  const old = new Date(Date.now() - 40 * DAY);
  const age = () => prisma.establishment.update({ where: { id }, data: { calendarUpdatedAt: old, calendarReminderCount: 2, calendarReminderAt: old } });
  return { w, id, agent, add, sync, old, age };
}

describe("4 : interrupteur fermé, existant résoluble", () => {
  it("fermé + suspendu (même archivé) : overview réel, confirmation sans fetch, P2 repart, créations refusées", async () => {
    const s = await setup();
    const { id: feed } = await s.add();
    expect((await s.agent.post("/api/admin/ical/export")).status).toBe(200);
    await s.age();
    remote.body = cal();
    const held = (await s.sync(feed)).body;
    expect(held.release.nights).toBe(3);
    await prisma.establishment.update({ where: { id: s.id }, data: { archivedAt: new Date() } });
    delete process.env.ICAL_ENABLED;

    const overview = (await s.agent.get("/api/admin/ical")).body;
    expect(overview).toMatchObject({ enabled: false, trial: false });
    expect(overview.feeds).toHaveLength(1);
    expect(overview.feeds[0].release.id).toBe(held.release.id);
    expect(overview.exportCreatedAt).not.toBeNull();

    for (const r of [
      await s.agent.post("/api/admin/ical/feeds").send({ url: URL_B }),
      await s.sync(feed),
      await s.sync(feed, { acceptRelease: true }),
      await s.agent.post("/api/admin/ical/export")
    ]) expect([r.status, r.body.error]).toEqual([403, "ICAL_DISABLED"]);

    const calls = remote.calls;
    const confirmed = await s.sync(feed, { acceptRelease: held.release.id });
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.lastError).toBeNull();
    expect(remote.calls).toBe(calls);
    expect(await blocks()).toHaveLength(0);
    // Instantané vide : la résolution de la suspension vaut quand même mise à jour P2.
    expect(await lodging(s.id)).toMatchObject({ calendarReminderCount: 0, calendarReminderAt: null });
    expect((await lodging(s.id)).calendarUpdatedAt!.getTime()).toBeGreaterThan(s.old.getTime());

    expect((await s.agent.delete("/api/admin/ical/export")).status).toBe(200);
    expect((await s.agent.delete(`/api/admin/ical/feeds/${feed}`)).status).toBe(200);
  });

  it("fermé : la synchro périodique et l’export public des flux existants continuent", async () => {
    const s = await setup();
    const { id: feed } = await s.add();
    const { path } = (await s.agent.post("/api/admin/ical/export")).body;
    delete process.env.ICAL_ENABLED;
    remote.body = cal(["u1", 0, 3], ["u2", 10, 12]);
    await syncDueFeeds(mail(), new Date(Date.now() + 2 * 60 * 60 * 1000));
    expect(await blocks()).toHaveLength(2);
    const exported = await s.agent.get(path);
    expect(exported.status).toBe(200);
    expect(exported.text).toContain("BEGIN:VCALENDAR");
    expect((await prisma.icalFeed.findUniqueOrThrow({ where: { id: feed } })).lastError).toBeNull();
  });

  it("défaut fermé : seul « true » exact ouvre aux propriétaires", async () => {
    const s = await setup();
    for (const value of [undefined, "TRUE", "1", " true"]) {
      if (value === undefined) delete process.env.ICAL_ENABLED;
      else process.env.ICAL_ENABLED = value;
      expect((await s.agent.get("/api/admin/ical")).body).toMatchObject({ enabled: false, feeds: [] });
      expect((await s.agent.post("/api/admin/ical/feeds").send({ url: URL_A })).status).toBe(403);
    }
    process.env.ICAL_ENABLED = "true";
    expect((await s.agent.get("/api/admin/ical")).body.enabled).toBe(true);
  });
});

describe("4 : suspensions côté admin", () => {
  it("liste globale et résolution d’un autre logement, archivé et mensuel compris", async () => {
    const s = await setup();
    const { id: feedA } = await s.add();
    const other = await createOwnerB();
    const agentB = await loginCookieClient(other.owner);
    const feedB = (await agentB.post("/api/admin/ical/feeds").send({ url: URL_B })).body.id;
    remote.body = cal();
    const releaseA = (await s.sync(feedA)).body.release;
    const releaseB = (await agentB.post(`/api/admin/ical/feeds/${feedB}/sync`)).body.release;
    await prisma.establishment.update({
      where: { id: other.lodging.id },
      data: { archivedAt: new Date(), rentalKind: "UNFURNISHED_MONTHLY" }
    });
    delete process.env.ICAL_ENABLED;

    expect((await s.agent.get("/api/admin/ical-held")).status).toBe(403);
    const adminUser = await createAdmin();
    await prisma.user.update({ where: { id: adminUser.id }, data: { activeEstablishmentId: s.id } });
    const admin = await loginCookieClient(adminUser);
    const list = await admin.get("/api/admin/ical-held");
    expect(list.status).toBe(200);
    expect(list.body.map((f: { id: string }) => f.id).sort()).toEqual([feedA, feedB].sort());
    expect(list.body.find((f: { id: string }) => f.id === feedB)).toMatchObject({
      lodgingName: "Logement B",
      release: { id: releaseB.id, nights: 3 }
    });

    expect((await admin.post(`/api/admin/ical-held/${feedB}/resolve`).send({})).status).toBe(400);
    expect((await admin.post(`/api/admin/ical-held/${feedB}/resolve`).send({ acceptRelease: "perime" })).status).toBe(409);
    const calls = remote.calls;
    const resolved = await admin.post(`/api/admin/ical-held/${feedB}/resolve`).send({ acceptRelease: releaseB.id });
    expect(resolved.status).toBe(200);
    expect(remote.calls).toBe(calls);
    expect(await blocks(other.lodging.id)).toHaveLength(0);
    expect((await admin.post(`/api/admin/ical-held/${feedA}/resolve`).send({ acceptRelease: releaseA.id })).status).toBe(200);
    expect((await admin.get("/api/admin/ical-held")).body).toEqual([]);
  });

  it("alerte hebdomadaire sans fetch, même si le flux devient illisible", async () => {
    const s = await setup();
    const { id: feed } = await s.add();
    remote.body = cal();
    const t0 = new Date();
    await syncFeed(mail(), await prisma.icalFeed.findUniqueOrThrow({ where: { id: feed } }), t0);
    const heldMails = async () => {
      await settleDispatches();
      return getTestMailOutbox().filter((m) => m.to[0]!.email === s.w.owner.email && m.subject.includes("suspendue"));
    };
    expect(await heldMails()).toHaveLength(1);

    // J0 : le passage de conformité ne double pas l’alerte et ne relit pas le flux.
    let calls = remote.calls;
    await runComplianceJobs(mail(), t0);
    expect(remote.calls).toBe(calls);
    expect(await heldMails()).toHaveLength(1);

    // Le flux devient illisible : la synchro échoue, la suspension demeure.
    remote.body = "<html/>";
    await syncFeed(mail(), await prisma.icalFeed.findUniqueOrThrow({ where: { id: feed } }), new Date(+t0 + DAY));
    expect((await prisma.icalFeed.findUniqueOrThrow({ where: { id: feed } })).heldSince).not.toBeNull();

    // J7 puis J14 : rappel hebdomadaire par la conformité, toujours sans fetch.
    calls = remote.calls;
    await runComplianceJobs(mail(), new Date(+t0 + 7 * DAY));
    expect(await heldMails()).toHaveLength(2);
    await runComplianceJobs(mail(), new Date(+t0 + 14 * DAY));
    expect(await heldMails()).toHaveLength(3);
    expect(remote.calls).toBe(calls);
  });
});

describe("4 : P2 et résolution", () => {
  it("deux flux suspendus : P2 ne repart qu’à la résolution du dernier", async () => {
    const s = await setup();
    const f1 = (await s.add()).id;
    const f2 = (await s.add(URL_B)).id;
    await s.age();
    remote.body = cal();
    await s.sync(f1);
    const release2 = (await s.sync(f2)).body.release;

    // Synchro propre non vide sur f1 : la suspension de f2 gèle toujours P2.
    remote.body = cal(["u1", 0, 3], ["u2", 10, 13]);
    expect((await s.sync(f1)).body.lastError).toBeNull();
    expect((await lodging(s.id)).calendarUpdatedAt).toEqual(s.old);

    // Résolution du dernier flux suspendu, instantané vide : P2 repart.
    expect((await s.sync(f2, { acceptRelease: release2.id })).status).toBe(200);
    expect((await lodging(s.id)).calendarUpdatedAt!.getTime()).toBeGreaterThan(s.old.getTime());
    expect(await lodging(s.id)).toMatchObject({ calendarReminderCount: 0, calendarReminderAt: null });
  });

  it("suppression d’un flux suspendu : même reset, seulement sans autre suspension", async () => {
    const s = await setup();
    const heldFeed = (url: string) =>
      prisma.icalFeed.create({ data: { establishmentId: s.id, url, provider: "Airbnb", heldSince: new Date(), lastError: "ICAL_SUSPICIOUS" } });
    const f1 = await heldFeed(URL_A);
    const f2 = await heldFeed(URL_B);
    await s.age();
    expect((await s.agent.delete(`/api/admin/ical/feeds/${f1.id}`)).status).toBe(200);
    expect((await lodging(s.id)).calendarUpdatedAt).toEqual(s.old);
    expect((await s.agent.delete(`/api/admin/ical/feeds/${f2.id}`)).status).toBe(200);
    expect((await lodging(s.id)).calendarUpdatedAt!.getTime()).toBeGreaterThan(s.old.getTime());
    expect(await lodging(s.id)).toMatchObject({ calendarReminderCount: 0, calendarReminderAt: null });
  });

  it("flux d’un autre logement : la confirmation propriétaire ne rafraîchit pas P2, la résolution admin si", async () => {
    const s = await setup();
    const { id: feed } = await s.add();
    const other = await createOwnerB();
    const agentB = await loginCookieClient(other.owner);
    await agentB.post("/api/admin/ical/feeds").send({ url: URL_A });
    await s.age();
    remote.body = cal();
    const release = (await s.sync(feed)).body.release;
    const confirmed = await s.sync(feed, { acceptRelease: release.id });
    expect(confirmed.body.lastError).toBe("ICAL_OTHER_LODGING");
    expect((await lodging(s.id)).calendarUpdatedAt).toEqual(s.old);

    remote.body = cal(["u1", 0, 3]);
    await s.sync(feed);
    remote.body = cal();
    const release2 = (await s.sync(feed)).body.release;
    const admin = await loginCookieClient(await createAdmin());
    expect((await admin.post(`/api/admin/ical-held/${feed}/resolve`).send({ acceptRelease: release2.id })).status).toBe(200);
    expect((await lodging(s.id)).calendarUpdatedAt!.getTime()).toBeGreaterThan(s.old.getTime());
  });
});

describe("4 : instantané et érosion", () => {
  it("60 plages : ranges tronquées à 50, total et nuits cumulées annoncés", async () => {
    const s = await setup();
    remote.body = cal(...Array.from({ length: 60 }, (_, i) => [`u${i}`, i * 3, i * 3 + 1] as [string, number, number]));
    const { id: feed } = await s.add();
    remote.body = cal();
    const release = (await s.sync(feed)).body.release;
    expect(release.ranges).toHaveLength(50);
    expect(release).toMatchObject({ nights: 60, rangesTotal: 60, cumulativeNights: 60 });
  });

  it("érosion de 2 en 2 : suspension à 10 → 8, puis base réinitialisée par la confirmation", async () => {
    const s = await setup();
    remote.body = cal(["u", 0, 20]);
    const { id: feed } = await s.add();
    for (const end of [18, 16, 14, 12, 10]) {
      remote.body = cal(["u", 0, end]);
      expect((await s.sync(feed)).body.lastError).toBeNull();
    }
    remote.body = cal(["u", 0, 8]);
    const held = (await s.sync(feed)).body;
    expect(held.lastError).toBe("ICAL_SUSPICIOUS");
    expect(held.release).toMatchObject({ nights: 2, cumulativeNights: 12 });
    expect(await blocks()).toMatchObject([{ endDate: day(10) }]);

    expect((await s.sync(feed, { acceptRelease: held.release.id })).status).toBe(200);
    expect(await blocks()).toMatchObject([{ endDate: day(8) }]);
    // Base = 8 nuits : 6 puis 4 passent, 2 suspend (cumul 6, plus de la moitié de 8).
    for (const end of [6, 4]) {
      remote.body = cal(["u", 0, end]);
      expect((await s.sync(feed)).body.lastError).toBeNull();
    }
    remote.body = cal(["u", 0, 2]);
    const again = (await s.sync(feed)).body;
    expect(again.lastError).toBe("ICAL_SUSPICIOUS");
    expect(again.release).toMatchObject({ nights: 2, cumulativeNights: 6 });
    expect(await blocks()).toMatchObject([{ endDate: day(4) }]);
  });
});
