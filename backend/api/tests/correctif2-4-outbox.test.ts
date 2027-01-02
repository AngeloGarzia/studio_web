import { afterEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/infra/db.js";
import type { MailSender, SendMailInput } from "../src/infra/mail.js";
import { runComplianceJobs } from "../src/modules/compliance/complianceJobs.js";
import { MailService } from "../src/modules/mail/mail.service.js";
import { settleDispatches } from "../src/modules/mail/mailOutbox.js";
import { PrismaSettingsRepository } from "../src/modules/settings/settings.repository.js";
import { createClient, createOwnerA } from "./factories.js";
import { loginCookieClient } from "./http.js";
import { getTestMailOutbox } from "./testMail.js";

const H = 3_600_000;
const ADMIN = "admin-test@example.test";
const svc = (s: MailSender) => new MailService(s, new PrismaSettingsRepository(prisma));
function mailer() {
  const state = { down: (_to: string) => false, sent: [] as string[] };
  const service = svc({ enabled: true, async send(m: SendMailInput) { const to = m.to[0]!.email; if (state.down(to)) throw new Error("down"); state.sent.push(to); } });
  return { state, service };
}
const row = (id: string) => prisma.establishment.findUniqueOrThrow({ where: { id } });
const quiet = () => { vi.spyOn(console, "error").mockImplementation(() => {}); vi.spyOn(console, "warn").mockImplementation(() => {}); };
const to = (email: string) => getTestMailOutbox().filter((m) => m.to[0]!.email === email);
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

async function stale(email?: null) {
  const w = await createOwnerA();
  if (email === null) await prisma.owner.update({ where: { id: w.ownerProfileId }, data: { email: null } });
  await prisma.establishment.update({ where: { id: w.lodging.id }, data: { calendarUpdatedAt: new Date(Date.now() - 800 * H) } });
  return w;
}

describe("4 : outbox, compteurs, idempotence", () => {
  it("crash avant l’alerte admin : rien n’est réclamé, le compteur attend un avis confirmé", async () => {
    quiet();
    const w = await stale(null);
    const t0 = new Date();
    let started = false;
    let release = () => {};
    const crashed = runComplianceJobs(svc({ enabled: true, send: async () => { started = true; await new Promise<void>((r) => (release = r)); throw new Error("crash"); } }), t0);
    for (let i = 0; i < 100 && !started; i++) await new Promise((r) => setTimeout(r, 30));
    try {
      expect(started).toBe(true);
      expect(await prisma.jobAlert.count()).toBe(0);
      await prisma.jobLock.updateMany({ data: { lockedUntil: new Date(0) } });
      const { state, service } = mailer();
      state.down = () => true;
      await runComplianceJobs(service, t0);
      expect((await row(w.lodging.id)).calendarReminderCount).toBe(0);
      state.down = () => false;
      // La ligne est réclamée en HELD sous bail par l’envoi crashé : la
      // reprise attend l’expiration du bail plutôt que de renvoyer en double.
      await prisma.mailOutbox.updateMany({ where: { status: "HELD" }, data: { nextAttemptAt: new Date(0) } });
      await runComplianceJobs(service, t0);
      expect(state.sent).toEqual([ADMIN]);
      expect((await row(w.lodging.id)).calendarReminderCount).toBe(1);
    } finally {
      release();
      await crashed;
    }
    expect(await prisma.jobAlert.count()).toBe(1);
  });

  it("crash entre l’alerte admin et le compteur : un seul avis, compteur repris", async () => {
    quiet();
    const w = await stale(null);
    const { state, service } = mailer();
    await runComplianceJobs(service);
    await prisma.establishment.update({ where: { id: w.lodging.id }, data: { calendarReminderCount: 0, calendarReminderAt: null } });
    await prisma.jobAlert.deleteMany();
    await runComplianceJobs(service, new Date(Date.now() + H));
    expect(state.sent).toEqual([ADMIN]);
    expect((await row(w.lodging.id)).calendarReminderCount).toBe(1);
  });

  it("envoi partiel : le second destinataire est relancé, le premier non, le compteur avance une fois", async () => {
    quiet();
    const w = await stale();
    const co = await prisma.owner.create({ data: { firstName: "C", lastName: "O", email: "co@test.local" } });
    await prisma.establishmentOwner.create({ data: { establishmentId: w.lodging.id, ownerId: co.id } });
    const { state, service } = mailer();
    state.down = (m) => m === "co@test.local";
    await runComplianceJobs(service);
    expect(state.sent).toEqual([w.owner.email]);
    expect((await row(w.lodging.id)).calendarReminderCount).toBe(0);
    state.down = () => false;
    await runComplianceJobs(service, new Date(Date.now() + H));
    await runComplianceJobs(service, new Date(Date.now() + 2 * H));
    expect(state.sent).toEqual([w.owner.email, "co@test.local"]);
    expect((await row(w.lodging.id)).calendarReminderCount).toBe(1);
  });

  it("envoi confirmé en échec : ligne complète et chiffrée, rejouable par la file", async () => {
    quiet();
    const { state, service } = mailer();
    state.down = () => true;
    const notice = { to: "r@test.local", subject: "S", text: "contenu-secret", event: "e1" };
    await service.sendNotice(notice).catch(() => false);
    const [held] = await prisma.mailOutbox.findMany();
    expect(held!.payload).toBeTruthy();
    expect(JSON.stringify(held)).not.toContain("contenu-secret");
    state.down = () => false;
    await service.retryOutbox(new Date(Date.now() + H));
    expect(await service.sendNotice(notice)).toBe(true);
    expect(state.sent).toEqual(["r@test.local"]);
  });

  it("quittance de réservation et contre-proposition : un rejeu n’envoie qu’une fois", async () => {
    const w = await createOwnerA();
    const c = await createClient();
    const agent = await loginCookieClient(w.owner);
    const past = await prisma.booking.create({ data: { establishmentId: w.lodging.id, userId: c.id, startDate: new Date("2026-01-01"), endDate: new Date("2026-01-05"), status: "CONFIRMED" } });
    const q = {
      bailleurName: "B", bailleurAddress: "1 rue", bailleurPhone: "0102030405", bailleurEmail: w.owner.email, tenantName: "Loc", logement: "L",
      periodFrom: "2026-01-01", periodTo: "2026-01-05", rentCents: 50000, chargesCents: 0, receivedCents: 50000, paymentDate: "2026-01-01",
      paymentMethod: "virement", place: "Sète", issueDate: "2026-01-06", feeLines: []
    };
    const send = (body: object) => agent.post(`/api/admin/bookings/${past.id}/quittance`).send(body);
    expect((await Promise.all([send(q), send(q)])).map((r) => r.status)).toEqual([200, 200]);
    await send(q);
    expect(to(c.email)).toHaveLength(1);
    await send({ ...q, receivedCents: 40000 });
    expect(to(c.email)).toHaveLength(2);

    const req = await prisma.booking.create({ data: { establishmentId: w.lodging.id, userId: c.id, startDate: new Date("2030-06-10"), endDate: new Date("2030-06-12"), respondBy: new Date(Date.now() + 5 * H) } });
    const p = { proposedStart: "2030-06-20", proposedEnd: "2030-06-22", message: "Autres dates" };
    const propose = (body: object) => agent.post(`/api/admin/bookings/${req.id}/proposal`).send(body);
    expect((await propose(p)).status).toBe(200);
    await propose(p);
    expect(to(c.email)).toHaveLength(3);
    await propose({ ...p, message: "Encore d’autres" });
    expect(to(c.email)).toHaveLength(4);
  });

  it("rafale de chat : tous les messages passent, un seul e-mail par destinataire et par heure", async () => {
    const w = await createOwnerA();
    const c = await createClient();
    vi.useFakeTimers({ toFake: ["Date"] });
    const t0 = Math.ceil(Date.now() / H) * H + 60_000;
    vi.setSystemTime(t0);
    const conv = await prisma.conversation.create({ data: { clientId: c.id, establishmentId: w.lodging.id } });
    const client = await loginCookieClient(c);
    const owner = await loginCookieClient(w.owner);
    for (let i = 0; i < 8; i++) {
      expect((await client.post(`/api/chat/messages/${conv.id}`).send({ body: `m${i}` })).status).toBe(200);
      expect((await owner.post(`/api/chat/messages/${conv.id}`).send({ body: `r${i}` })).status).toBe(200);
    }
    await settleDispatches();
    expect(await prisma.message.count()).toBe(16);
    expect([to(w.owner.email).length, to(c.email).length]).toEqual([1, 1]);
    vi.setSystemTime(t0 + H);
    await client.post(`/api/chat/messages/${conv.id}`).send({ body: "plus tard" });
    await settleDispatches();
    expect(to(w.owner.email)).toHaveLength(2);
  });

  it("panne SMTP : la file est bornée, le refus est visible et n’est pas présenté comme un envoi", async () => {
    quiet();
    await prisma.mailOutbox.createMany({
      data: Array.from({ length: 2000 }, (_, i) => ({ label: "notice", toEmail: `u${i}@test.local`, subject: "S", text: "", html: "", payload: "x", lastError: "down", nextAttemptAt: new Date(Date.now() + H) }))
    });
    const { state, service } = mailer();
    state.down = () => true;
    for (let i = 0; i < 3; i++) service.notifyNotice({ to: "n@test.local", subject: "S", text: "T" });
    await settleDispatches();
    await expect(service.sendPasswordReset({ to: "n@test.local", name: "", resetUrl: "http://x" })).rejects.toThrow();
    await expect(service.sendNotice({ to: "n@test.local", subject: "S", text: "T", event: "e" }).catch(() => false)).resolves.toBe(false);
    expect(await prisma.mailOutbox.count({ where: { status: { not: "FAILED" } } })).toBe(2000);
    // Traces identifiées label + événement + destinataire : notice (dédupliquée x3),
    // password-reset et notice-confirmed laissent chacune la leur.
    expect(await prisma.mailOutbox.count({ where: { status: "FAILED", lastError: "MAIL_QUEUE_FULL" } })).toBe(3);
  });
});
