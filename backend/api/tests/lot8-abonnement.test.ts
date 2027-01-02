import type { Prisma, PublicationStatus } from "@prisma/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/infra/db.js";
import type { MailSender, SendMailInput } from "../src/infra/mail.js";
import { enforceVerifiedOwners, runComplianceJobs } from "../src/modules/compliance/complianceJobs.js";
import { MailService } from "../src/modules/mail/mail.service.js";
import { PrismaSettingsRepository } from "../src/modules/settings/settings.repository.js";
import { createAdmin, createOwnerA, createOwnerB } from "./factories.js";
import { loginCookieClient } from "./http.js";

const H = 3_600_000;
const T0 = new Date("2028-03-01T10:00:00Z").getTime();
const at = (h: number) => new Date(T0 + h * H);
const row = (id: string) => prisma.establishment.findUniqueOrThrow({ where: { id } });
const sub = (ownerId: string, year = 2028) => prisma.ownerSubscription.findUnique({ where: { ownerId_year: { ownerId, year } } });
const set = (id: string, data: Prisma.EstablishmentUpdateInput) => prisma.establishment.update({ where: { id }, data });

function mailer() {
  const state = { down: false, sent: [] as SendMailInput[], during: null as null | (() => Promise<unknown>) };
  const sender: MailSender = { enabled: true, async send(m) { if (state.down) throw new Error("down"); await state.during?.(); state.sent.push(m); } };
  return { state, service: new MailService(sender, new PrismaSettingsRepository(prisma)) };
}
afterEach(() => vi.restoreAllMocks());

async function setup(verified = true) {
  const w = await createOwnerA();
  if (verified) await prisma.owner.update({ where: { id: w.ownerProfileId }, data: { identityVerifiedAt: new Date() } });
  await set(w.lodging.id, { calendarUpdatedAt: at(0) });
  const admin = await loginCookieClient(await createAdmin());
  const pay = (year = 2028) => admin.post(`/api/admin/owners/${w.ownerProfileId}/subscription/paid`).send({ year });
  const m = mailer();
  const run = (h: number) => runComplianceJobs(m.service, at(h));
  const exhaust = async () => { for (const h of [0, 48, 96, 144, 192]) await run(h); };
  let n = 0;
  const extra = (data: Partial<Prisma.EstablishmentUncheckedCreateInput>) =>
    prisma.establishment.create({ data: { name: `X${++n}`, slug: `x-${n}`, calendarUpdatedAt: at(0), owners: { create: { ownerId: w.ownerProfileId } }, ...data } });
  return { w, id: w.lodging.id, ownerId: w.ownerProfileId, admin, pay, run, exhaust, extra, ...m };
}

describe("lot8 PAID", () => {
  it("T7 : sur chaque état de bien, seul le bien masqué pour impayé revient", async () => {
    const s = await setup();
    const untouched: Array<[string, PublicationStatus, boolean]> = [];
    for (const [status, visible] of [["DRAFT", false], ["PENDING_REVIEW", false], ["HIDDEN", false]] as const) {
      untouched.push([(await s.extra({ publicationStatus: status, isVisible: visible })).id, status, visible]);
    }
    const calendar = await s.extra({ publicationStatus: "PUBLISHED", isVisible: true, calendarUpdatedAt: at(-900), calendarReminderCount: 4, calendarReminderAt: at(-100) });
    untouched.push([calendar.id, "HIDDEN", false]);
    const withdrawn = await s.extra({ publicationStatus: "PENDING_WITHDRAWAL", isVisible: true });
    await s.admin.post(`/api/admin/establishments/${withdrawn.id}/withdraw`);
    untouched.push([withdrawn.id, "HIDDEN", false]);
    const archived = await s.extra({ publicationStatus: "HIDDEN", isVisible: false, archivedAt: at(-10) });
    untouched.push([archived.id, "HIDDEN", false]);
    const pending = await s.extra({ publicationStatus: "PENDING_WITHDRAWAL", isVisible: true });

    await s.exhaust();
    expect((await sub(s.ownerId))?.status).toBe("HIDDEN");
    for (const id of [s.id, pending.id]) expect(await row(id)).toMatchObject({ publicationStatus: "HIDDEN", isVisible: false, hiddenForUnpaid: true });
    for (const [id, status] of untouched) expect(await row(id)).toMatchObject({ publicationStatus: status, hiddenForUnpaid: false });

    const res = await s.pay();
    expect(res.body).toMatchObject({ status: "PAID", paymentEnabled: false });
    expect(await row(s.id)).toMatchObject({ publicationStatus: "PUBLISHED", isVisible: true, hiddenForUnpaid: false });
    expect(await row(pending.id)).toMatchObject({ publicationStatus: "PENDING_WITHDRAWAL", isVisible: true });
    for (const [id, status, visible] of untouched) expect(await row(id)).toMatchObject({ publicationStatus: status, isVisible: visible });
  });

  it("un marqueur résiduel sur un autre état ne republie rien", async () => {
    const s = await setup();
    const cases: Array<Partial<Prisma.EstablishmentUncheckedCreateInput>> = [
      { publicationStatus: "DRAFT" }, { publicationStatus: "PENDING_REVIEW" },
      { publicationStatus: "HIDDEN", archivedAt: at(0) }, { publicationStatus: "HIDDEN", identityRestoreStatus: "PUBLISHED" }
    ];
    const rows = [];
    for (const c of cases) rows.push(await s.extra({ ...c, isVisible: false, hiddenForUnpaid: true }));
    await s.pay();
    for (const r of rows) expect(await row(r.id)).toMatchObject({ publicationStatus: r.publicationStatus, isVisible: false });
  });

  it("retrait et nouvelle demande refusés pendant l’impayé ; après modération PAID ne republie pas", async () => {
    const s = await setup();
    const a = await s.extra({ publicationStatus: "PUBLISHED", isVisible: true });
    const b = await s.extra({ publicationStatus: "PUBLISHED", isVisible: true });
    await s.exhaust();
    expect((await s.admin.post(`/api/admin/establishments/${s.id}/withdraw`)).status).toBe(409);
    const report = await prisma.listingReport.create({ data: { establishmentId: a.id, reason: "x", ownerContactedAt: new Date() } });
    expect((await s.admin.post(`/api/admin/listing-reports/${report.id}/hide`)).status).toBe(200);
    expect((await s.admin.post(`/api/admin/establishments/${b.id}/publication-request`)).status).toBe(409);
    await s.pay();
    expect((await row(s.id)).publicationStatus).toBe("PUBLISHED");
    expect((await row(a.id)).publicationStatus).toBe("HIDDEN");
    expect((await row(b.id)).publicationStatus).toBe("PUBLISHED");
  });

  it("P1 : sans propriétaire vérifié, PAID ne republie pas", async () => {
    const s = await setup(false);
    const waiting = await s.extra({ publicationStatus: "PUBLISHED", isVisible: true });
    await s.exhaust();
    await set(waiting.id, { publicationStatus: "PUBLISHED", isVisible: true, hiddenForUnpaid: false });
    await enforceVerifiedOwners(s.service);
    await s.pay();
    for (const id of [s.id, waiting.id]) expect(await row(id)).toMatchObject({ publicationStatus: "HIDDEN", isVisible: false });
    expect((await s.admin.get("/api/admin/unverified-listings")).body).toHaveLength(2);
  });

  it("un autre impayé sur le même bien maintient le masquage", async () => {
    const s = await setup();
    const b = await createOwnerB();
    await prisma.establishmentOwner.create({ data: { establishmentId: s.id, ownerId: b.ownerProfileId } });
    await set(b.lodging.id, { calendarUpdatedAt: at(0) });
    await s.exhaust();
    await s.pay();
    expect((await row(s.id)).publicationStatus).toBe("HIDDEN");
    await s.admin.post(`/api/admin/owners/${b.ownerProfileId}/subscription/paid`).send({ year: 2028 });
    expect((await row(s.id)).publicationStatus).toBe("PUBLISHED");
  });
});

describe("lot8 échéances et relances", () => {
  it("la ligne de l’année suivante est créée avant l’échéance, 2027 reste gratuit", async () => {
    const s = await setup();
    await set(s.id, { calendarUpdatedAt: new Date("2027-12-20") });
    await runComplianceJobs(s.service, new Date("2027-06-01T10:00:00Z"));
    expect((await sub(s.ownerId, 2027))?.status).toBe("FREE");
    expect(await sub(s.ownerId, 2028)).toBeNull();
    await runComplianceJobs(s.service, new Date("2027-12-10T10:00:00Z"));
    await runComplianceJobs(s.service, new Date("2027-12-31T22:00:00Z"));
    expect(await sub(s.ownerId, 2028)).toMatchObject({ status: "DUE", reminderCount: 0 });
    expect(s.state.sent).toHaveLength(0);
    expect((await s.pay(2027)).body.status).toBe("FREE");
    await runComplianceJobs(s.service, new Date("2027-12-31T23:30:00Z"));
    expect(await sub(s.ownerId, 2028)).toMatchObject({ status: "OVERDUE", reminderCount: 1 });
  });

  it("une relance ne compte qu’après envoi confirmé ; un paiement pendant l’envoi est conservé", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const s = await setup();
    s.state.down = true;
    await s.run(0);
    await runComplianceJobs(new MailService({ enabled: false, send: async () => {} }, new PrismaSettingsRepository(prisma)), at(1));
    expect(await sub(s.ownerId)).toMatchObject({ status: "DUE", reminderCount: 0, reminderAt: null });
    s.state.down = false;
    await s.run(2);
    await s.run(49);
    expect(await sub(s.ownerId)).toMatchObject({ reminderCount: 1, reminderAt: at(2) });
    s.state.during = () => s.pay();
    await s.run(50);
    expect(await sub(s.ownerId)).toMatchObject({ status: "PAID", reminderCount: 0 });
  });

  it("un impayé de l’année précédente continue, sans double relance", async () => {
    const s = await setup();
    await s.run(0);
    const jan = new Date("2029-01-02T10:00:00Z");
    await set(s.id, { calendarUpdatedAt: jan });
    await runComplianceJobs(s.service, jan);
    expect((await sub(s.ownerId))?.reminderCount).toBe(2);
    expect((await sub(s.ownerId, 2029))?.reminderCount).toBe(0);
  });

  it("aucun rappel pour un propriétaire sans bien publié ; année invalide refusée", async () => {
    const s = await setup();
    await set(s.id, { publicationStatus: "DRAFT", isVisible: false });
    await s.run(0);
    expect(s.state.sent).toHaveLength(0);
    expect((await s.pay(2028.5)).status).toBe(400);
  });
});
