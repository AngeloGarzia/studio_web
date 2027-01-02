import { readFileSync } from "node:fs";
import type { Prisma } from "@prisma/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/infra/db.js";
import type { MailSender, SendMailInput } from "../src/infra/mail.js";
import * as jobs from "../src/modules/compliance/complianceJobs.js";
import { MailService } from "../src/modules/mail/mail.service.js";
import { PrismaSettingsRepository } from "../src/modules/settings/settings.repository.js";
import { createAdmin, createOwnerA, createOwnerB } from "./factories.js";
import { httpClient, loginCookieClient } from "./http.js";

const H = 3_600_000;
const T0 = new Date("2028-03-01T10:00:00Z").getTime();
const at = (h: number) => new Date(T0 + h * H);
const ALL = ["cancellation", "times", "houseRules", "capacity"];
const row = (id: string) => prisma.establishment.findUniqueOrThrow({ where: { id } });
const set = (id: string, data: Prisma.EstablishmentUpdateInput) => prisma.establishment.update({ where: { id }, data });
const sub = (ownerId: string) => prisma.ownerSubscription.findUniqueOrThrow({ where: { ownerId_year: { ownerId, year: 2028 } } });
const many = (n: number, data: Partial<Prisma.EstablishmentCreateManyInput>) =>
  prisma.establishment.createMany({ data: Array.from({ length: n }, (_, i) => ({ name: `L${i}`, slug: `l-${i}`, ...data })) });
function mailer() {
  const state = { down: false, sent: [] as SendMailInput[] };
  const sender: MailSender = { enabled: true, async send(m) { if (state.down) throw new Error("down"); state.sent.push(m); } };
  return { state, service: new MailService(sender, new PrismaSettingsRepository(prisma)) };
}
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe("correctif 4 : masquage sans vérifié", () => {
  it("plus de 500 fiches sont toutes masquées en un passage", async () => {
    await many(620, { publicationStatus: "PUBLISHED", isVisible: true });
    await jobs.enforceVerifiedOwners(mailer().service);
    expect(await prisma.establishment.count({ where: { publicationStatus: "PUBLISHED" } })).toBe(0);
  });

  it("l’écran admin atteint toutes les fiches au-delà de 200", async () => {
    await createOwnerA();
    await many(230, { publicationStatus: "HIDDEN", identityRestoreStatus: "PUBLISHED" });
    const admin = await loginCookieClient(await createAdmin());
    const seen = new Set<string>();
    for (let offset = 0; offset < 300; offset += 100) {
      const res = await admin.get(`/api/admin/unverified-listings?limit=100&offset=${offset}`);
      expect(res.body.length).toBeLessThanOrEqual(100);
      for (const r of res.body) seen.add(r.id);
    }
    expect(seen.size).toBe(230);
  });

  it("isVisible volontairement faux est respecté au rétablissement", async () => {
    const a = await createOwnerA();
    const b = await createOwnerB();
    await set(a.lodging.id, { isVisible: false, publicationStatus: "PENDING_WITHDRAWAL" });
    await jobs.enforceVerifiedOwners(mailer().service);
    const admin = await loginCookieClient(await createAdmin());
    await admin.post(`/api/admin/directory/owners/${a.ownerProfileId}/verify-identity`);
    expect(await row(a.lodging.id)).toMatchObject({ publicationStatus: "PENDING_WITHDRAWAL", isVisible: false });
    await admin.post(`/api/admin/directory/owners/${b.ownerProfileId}/verify-identity`);
    expect(await row(b.lodging.id)).toMatchObject({ publicationStatus: "PUBLISHED", isVisible: true });
  });

});

describe("correctif 6 : abonnement", () => {
  beforeEach(() => {
    process.env.SUBSCRIPTION_AMOUNT_CENTS = "12000";
    process.env.SUBSCRIPTION_PAYMENT_METHOD = "virement sur le compte indiqué au contrat";
  });
  afterEach(() => { delete process.env.SUBSCRIPTION_AMOUNT_CENTS; delete process.env.SUBSCRIPTION_PAYMENT_METHOD; });

  async function setup(verified = true) {
    const w = await createOwnerA();
    const id = w.lodging.id;
    const ownerId = w.ownerProfileId;
    if (verified) await prisma.owner.update({ where: { id: ownerId }, data: { identityVerifiedAt: new Date() } });
    await set(id, { calendarUpdatedAt: at(0), description: "Studio" });
    await prisma.portfolioMedia.create({ data: { establishmentId: id, type: "image", s3Key: "k", isPublished: true } });
    await prisma.dayConfig.create({ data: { establishmentId: id, date: at(0), priceCents: 5000 } });
    const admin = await loginCookieClient(await createAdmin());
    const m = mailer();
    const run = (h: number) => jobs.runComplianceJobs(m.service, at(h));
    const exhaust = async () => { for (const h of [0, 48, 96, 144, 192]) await run(h); };
    const pay = () => admin.post(`/api/admin/owners/${ownerId}/subscription/paid`).send({ year: 2028 });
    const verify = () => admin.post(`/api/admin/directory/owners/${ownerId}/verify-identity`);
    return { id, ownerId, admin, run, exhaust, pay, verify, ...m };
  }
  const catalog = async () => (await httpClient().get("/api/public/establishments")).body.length;

  it("séquence : impayé, masquage, perte de vérification, PAID ne remet rien en ligne avant vérification", async () => {
    const s = await setup();
    await s.exhaust();
    expect((await sub(s.ownerId)).status).toBe("HIDDEN");
    await prisma.owner.update({ where: { id: s.ownerId }, data: { identityVerifiedAt: null } });
    await s.pay();
    expect(await catalog()).toBe(0);
    expect((await s.admin.get("/api/admin/unverified-listings")).body).toHaveLength(1);
    await s.verify();
    expect(await catalog()).toBe(1);
  });

  it("sans e-mail : alerte admin confirmée, compteur, puis masquage", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const s = await setup();
    await prisma.owner.update({ where: { id: s.ownerId }, data: { email: null } });
    s.state.down = true;
    await s.run(0);
    expect((await sub(s.ownerId)).reminderCount).toBe(0);
    s.state.down = false;
    await s.run(1);
    await s.run(2);
    expect(s.state.sent.map((m) => m.to[0]!.email)).toEqual(["admin-test@example.test"]);
    expect(await sub(s.ownerId)).toMatchObject({ status: "OVERDUE", reminderCount: 1 });
    for (const [i, h] of [49, 97, 145].entries()) {
      await s.run(h);
      expect((await sub(s.ownerId)).reminderCount).toBe(i + 2);
    }
    await s.run(193);
    expect((await sub(s.ownerId)).status).toBe("HIDDEN");
    expect(await row(s.id)).toMatchObject({ publicationStatus: "HIDDEN", hiddenForUnpaid: true });
    expect(s.state.sent).toHaveLength(1);
  });

  it("publication refusée tant que l’impayé court, par tous les chemins", async () => {
    const s = await setup();
    await s.exhaust();
    const publish = () => s.admin.post(`/api/admin/establishments/${s.id}/publish`).send({ acceptEmpty: ALL });
    expect((await publish()).body.error).toBe("SUBSCRIPTION_UNPAID");
    await s.admin.post(`/api/admin/establishments/${s.id}/publication-request`);
    expect((await publish()).body.error).toBe("SUBSCRIPTION_UNPAID");
    await s.admin.patch(`/api/admin/establishments/${s.id}`).send({ isVisible: true });
    expect(await catalog()).toBe(0);
    await s.pay();
    expect((await publish()).status).toBe(200);
  });

  it("la vérification d’identité ne republie pas un impayé ; PAID le rend ensuite", async () => {
    const s = await setup(false);
    await jobs.enforceVerifiedOwners(s.service);
    await prisma.ownerSubscription.create({ data: { ownerId: s.ownerId, year: 2028, status: "HIDDEN" } });
    await s.verify();
    expect(await catalog()).toBe(0);
    expect(await row(s.id)).toMatchObject({ hiddenForUnpaid: true, unpaidRestoreStatus: "PUBLISHED" });
    await s.pay();
    expect(await catalog()).toBe(1);
  });

  it("en décembre, l’annuaire propose le règlement de l’année suivante", async () => {
    const s = await setup();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-12-10T10:00:00Z"));
    const admin = await loginCookieClient(await createAdmin("dec@test.local"));
    const find = async () => (await admin.get("/api/admin/directory")).body.owners.find((o: { id: string }) => o.id === s.ownerId).subscription;
    expect(await find()).toMatchObject({ year: 2028, status: "DUE" });
    await admin.post(`/api/admin/owners/${s.ownerId}/subscription/paid`).send({ year: 2028 });
    expect(await find()).toMatchObject({ year: 2028, status: "PAID" });
  });

  it("sans montant ou moyen de règlement, le job dort et l’admin le voit", async () => {
    const s = await setup();
    for (const key of ["SUBSCRIPTION_AMOUNT_CENTS", "SUBSCRIPTION_PAYMENT_METHOD"]) {
      const kept = process.env[key];
      delete process.env[key];
      await s.exhaust();
      expect(s.state.sent).toHaveLength(0);
      expect(await sub(s.ownerId)).toMatchObject({ status: "DUE", reminderCount: 0 });
      expect((await s.admin.get("/api/admin/subscription-reminders")).body).toMatchObject({ active: false });
      process.env[key] = kept;
    }
    expect((await s.admin.get("/api/admin/subscription-reminders")).body).toMatchObject({ active: true, amountCents: 12000 });
    await s.run(200);
    expect(s.state.sent[0]!.text).toContain("120");
    expect(s.state.sent[0]!.text).toContain("virement sur le compte indiqué au contrat");
    expect(s.state.sent[0]!.text).not.toMatch(/contactez l’administrateur/i);
  });
  it("le démarrage n’attend pas le masquage et survit à son échec", async () => {
    const src = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
    expect(src).not.toMatch(/await\s+(enforceVerifiedOwners|startComplianceJobs)/);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(prisma, "$transaction").mockRejectedValue(new Error("base indisponible"));
    vi.spyOn(prisma.establishment, "findMany").mockRejectedValue(new Error("base indisponible"));
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    // En dernier : restaurer un espion sur un délégué Prisma le casse.
    expect(jobs.startComplianceJobs(mailer().service)).toBeUndefined();
    for (let i = 0; i < 50 && !log.mock.calls.some((c) => String(c[0]).includes("identités")); i++) await new Promise((r) => setTimeout(r, 40));
    expect(log.mock.calls.some((c) => String(c[0]).includes("identités"))).toBe(true);
  });
});
