import { afterEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/infra/db.js";
import { buildSmtpMessage, type MailSender, type SendMailInput } from "../src/infra/mail.js";
import * as jobs from "../src/modules/compliance/complianceJobs.js";
import { MailService } from "../src/modules/mail/mail.service.js";
import { settleDispatches } from "../src/modules/mail/mailOutbox.js";
import { PrismaSettingsRepository } from "../src/modules/settings/settings.repository.js";
import { createAdmin, createClient, createOwnerA } from "./factories.js";
import { loginCookieClient } from "./http.js";

const H = 3_600_000;
const SECRET = "jetonsecret0123456789";
const link = `http://localhost:5173/choisir-mot-de-passe?token=${SECRET}`;
const svc = (s: MailSender) => new MailService(s, new PrismaSettingsRepository(prisma));
function mailer(enabled = true) {
  const state = { down: false, sent: [] as SendMailInput[] };
  const sender: MailSender = { enabled, async send(m) { if (state.down) throw new Error("down"); if (enabled) state.sent.push(m); } };
  return { state, service: svc(sender) };
}
const until = async (fn: () => Promise<boolean> | boolean) => {
  for (let i = 0; i < 60; i++) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error("timeout");
};
const quiet = () => { vi.spyOn(console, "error").mockImplementation(() => {}); vi.spyOn(console, "warn").mockImplementation(() => {}); };
const dump = async () => JSON.stringify(await prisma.$queryRawUnsafe('SELECT * FROM "MailOutbox"'));
const booking = { bookingId: "b1", startDate: new Date("2030-06-10"), endDate: new Date("2030-06-12"), status: "PENDING", guestEmail: "g@test.local", notes: SECRET };
const quittance = {
  to: "g@test.local", bailleurName: "B", bailleurAddress: "1 rue", bailleurPhone: "0102030405", bailleurEmail: "b@test.local",
  tenantName: "Loc", logement: "L", periodFrom: "2026-01-01", periodTo: "2026-01-31", rentCents: 50000, chargesCents: 0,
  receivedCents: 50000, paymentDate: "2026-01-05", paymentMethod: "virement", place: "Sète", issueDate: "2026-01-06", feeLines: [],
  extraAttachments: [{ filename: "annexe.pdf", content: Buffer.from(`%PDF-1.4 ${SECRET}`), contentType: "application/pdf" }]
};
const direct: Array<[string, (m: MailService) => Promise<unknown>]> = [
  ["activation", (m) => m.sendGuestAccountClaim({ to: "g@test.local", name: "G", setupUrl: link })],
  ["confirmation", (m) => m.sendAccountConfirmation({ to: "g@test.local", name: "G", setupUrl: link })],
  ["mot de passe", (m) => m.sendPasswordReset({ to: "g@test.local", name: "G", resetUrl: link })],
  ["contre-proposition", (m) => m.sendCounterProposal({ ...booking, proposedStart: booking.startDate, proposedEnd: booking.endDate, message: SECRET })],
  ["récapitulatif", (m) => m.sendBookingEmailToGuest(booking)],
  ["quittance", (m) => m.sendQuittance(quittance)]
];
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe("correctif 1 : outbox réelle", () => {
  it.each(direct)("%s : un crash pendant l’envoi laisse une ligne chiffrée, reprise ensuite", async (name, call) => {
    let started = 0;
    void call(svc({ enabled: true, send: async () => { started++; await new Promise(() => {}); } }));
    await until(() => started === 1);
    expect(await prisma.mailOutbox.count()).toBe(1);
    expect(await dump()).not.toContain(SECRET);
    const { state, service } = mailer();
    await service.retryOutbox(new Date(Date.now() + H));
    expect(state.sent).toHaveLength(1);
    if (name === "quittance") {
      expect(state.sent[0]!.attachments!.map((a) => a.filename)).toEqual(["quittance-loyer.pdf", "annexe.pdf"]);
      expect(state.sent[0]!.attachments![1]!.content.toString()).toContain(SECRET);
    } else expect(state.sent[0]!.text).toContain(SECRET);
  });

  it("SMTP désactivé : notifications et envois directs attendent en file, visibles de l’admin, puis partent", async () => {
    quiet();
    await createOwnerA();
    const off = mailer(false).service;
    off.notifyNotice({ to: "n@test.local", subject: "S", text: SECRET });
    await settleDispatches();
    await off.sendQuittance(quittance);
    await off.retryOutbox(new Date(Date.now() + H));
    const admin = await loginCookieClient(await createAdmin());
    const list = await admin.get("/api/admin/mail-failures");
    expect(list.body).toHaveLength(2);
    expect(list.body[0]).toMatchObject({ status: "PENDING", lastError: "MAIL_DISABLED" });
    expect(await dump()).not.toContain(SECRET);
    const { state, service } = mailer();
    await service.retryOutbox(new Date(Date.now() + H));
    expect(state.sent.map((m) => m.to[0]!.email).sort()).toEqual(["g@test.local", "n@test.local"]);
  });

  it("SMTP en panne : une quittance à deux destinataires n’en perd aucun et n’en double aucun", async () => {
    quiet();
    const sent: string[] = [];
    let down = true;
    const m = svc({ enabled: true, async send(i) { if (down && i.to[0]!.email === "g@test.local") throw new Error("down"); sent.push(i.to[0]!.email); } });
    await m.sendQuittance({ ...quittance, copies: [{ email: "o@test.local", name: "O" }] });
    expect(await prisma.mailOutbox.count({ where: { status: "PENDING" } })).toBe(1);
    down = false;
    await m.retryOutbox(new Date(Date.now() + H));
    await m.retryOutbox(new Date(Date.now() + 2 * H));
    expect(sent.sort()).toEqual(["g@test.local", "o@test.local"]);
  });

  it("idempotence : le même événement rejoué ne part qu’une fois et le Message-ID reste stable après crash", async () => {
    const { state, service } = mailer();
    service.notifyBookingCreated(booking);
    await settleDispatches();
    service.notifyBookingCreated(booking);
    await settleDispatches();
    expect(state.sent).toHaveLength(2);

    const seen: SendMailInput[] = [];
    svc({ enabled: true, send: async (i) => { seen.push(i); await new Promise(() => {}); } }).notifyNotice({ to: "c@test.local", subject: "S", text: "T" });
    await until(() => seen.length === 1);
    await service.retryOutbox(new Date(Date.now() + H));
    const from = { email: "no@x.fr" };
    const id = (i: SendMailInput) => (buildSmtpMessage(from, i) as { messageId?: string }).messageId;
    expect(id(seen[0]!)).toBeTruthy();
    expect(id(state.sent[2]!)).toBe(id(seen[0]!));
  });

  it("relance : un crash entre l’envoi et le compteur ne renvoie pas la même relance", async () => {
    quiet();
    const w = await createOwnerA();
    await prisma.establishment.update({ where: { id: w.lodging.id }, data: { calendarUpdatedAt: new Date(Date.now() - 800 * H) } });
    const { state, service } = mailer();
    await jobs.runComplianceJobs(service);
    await prisma.establishment.update({ where: { id: w.lodging.id }, data: { calendarReminderCount: 0, calendarReminderAt: null } });
    await jobs.runComplianceJobs(service);
    expect(state.sent).toHaveLength(1);
    expect((await prisma.establishment.findUniqueOrThrow({ where: { id: w.lodging.id } })).calendarReminderCount).toBe(1);
  });

  it("relance en échec : visible, sans doublon quand le job réessaie", async () => {
    quiet();
    const w = await createOwnerA();
    await prisma.establishment.update({ where: { id: w.lodging.id }, data: { calendarUpdatedAt: new Date(Date.now() - 800 * H) } });
    const { state, service } = mailer();
    state.down = true;
    await jobs.runComplianceJobs(service);
    await jobs.runComplianceJobs(service);
    expect(await prisma.mailOutbox.count({ where: { lastError: { not: "" } } })).toBe(1);
    state.down = false;
    await service.retryOutbox(new Date(Date.now() + H));
    await jobs.runComplianceJobs(service);
    expect(state.sent).toHaveLength(1);
  });

  it("adresse invalide ou absente : alerte visible, y compris pour un propriétaire", async () => {
    quiet();
    const w = await createOwnerA();
    await prisma.owner.update({ where: { id: w.ownerProfileId }, data: { email: null } });
    const { state, service } = mailer();
    service.notifyNotice({ to: "pas-une-adresse", subject: "S", text: "T" });
    service.notifyNotice({ to: "", subject: "S2", text: "T" });
    await settleDispatches();
    expect(state.sent).toHaveLength(0);
    expect(await prisma.mailOutbox.count({ where: { status: "FAILED" } })).toBe(2);
    await expect(service.sendPasswordReset({ to: "nope", name: "", resetUrl: link })).rejects.toThrow();
    const client = await loginCookieClient(await createClient());
    expect((await client.post("/api/bookings").send({ startDate: "2030-06-10", endDate: "2030-06-12" })).status).toBe(200);
    expect(await prisma.mailOutbox.count({ where: { status: "FAILED", lastError: "MAIL_MISSING_RECIPIENT" } })).toBe(2);
  });

  it("le verrou des jobs est renouvelé pendant une exécution longue", async () => {
    const w = await createOwnerA();
    await prisma.establishment.update({ where: { id: w.lodging.id }, data: { calendarUpdatedAt: new Date(Date.now() - 800 * H) } });
    let release = () => {};
    let started = false;
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    const run = jobs.runComplianceJobs(svc({ enabled: true, send: async () => { started = true; await new Promise<void>((r) => (release = r)); } }));
    await until(() => started);
    const before = (await prisma.jobLock.findFirstOrThrow()).lockedUntil.getTime();
    vi.advanceTimersByTime(20 * 60_000);
    try {
      await until(async () => (await prisma.jobLock.findFirstOrThrow()).lockedUntil.getTime() > before);
    } finally {
      release();
      await run;
    }
  });
});
