import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/infra/db.js";
import type { MailSender, SendMailInput } from "../src/infra/mail.js";
import { resetRateLimitBuckets } from "../src/middleware/rateLimit.js";
import { runComplianceJobs } from "../src/modules/compliance/complianceJobs.js";
import { alertUnreachableOwners, MailService } from "../src/modules/mail/mail.service.js";
import { alertLostMail, sendDirect, settleDispatches } from "../src/modules/mail/mailOutbox.js";
import { PrismaSettingsRepository } from "../src/modules/settings/settings.repository.js";
import { canonicalMailbox, issueSetupLink } from "../src/shared/accountLinks.js";
import { hashEmailCode, issueEmailCode } from "../src/shared/emailProof.js";
import { sha256 } from "../src/shared/secretBox.js";
import { createAdmin, createClient, createOwnerA, createOwnerB, seedVisibleEstablishment } from "./factories.js";
import { httpClient, loginCookieClient } from "./http.js";
import { getTestMailOutbox } from "./testMail.js";

const H = 3_600_000;
const ADMIN = "admin-test@example.test";
const svc = (s: MailSender) => new MailService(s, new PrismaSettingsRepository(prisma));
const quiet = () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
};
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function mailer() {
  const state = { down: (_to: string) => false, sent: [] as string[] };
  const service = svc({
    enabled: true,
    async send(m: SendMailInput) {
      const to = m.to[0]!.email;
      if (state.down(to)) throw new Error("down");
      state.sent.push(to);
    }
  });
  return { state, service };
}

async function fillQueue(n: number) {
  await prisma.mailOutbox.createMany({
    data: Array.from({ length: n }, (_, i) => ({
      label: "filler",
      toEmail: `f${i}@test.local`,
      subject: "S",
      text: "",
      html: "",
      payload: "x",
      lastError: "down",
      nextAttemptAt: new Date(Date.now() + H)
    }))
  });
}
const queued = () => prisma.mailOutbox.count({ where: { status: { in: ["PENDING", "HELD"] } } });
const msg = (to: string): SendMailInput => ({ to: [{ email: to }], subject: "S", text: "T", html: "<p>T</p>" });
const register = (email: string) => {
  resetRateLimitBuckets();
  return httpClient().post("/api/auth/register").send({ email });
};
const forgot = (email: string) => {
  resetRateLimitBuckets();
  return httpClient().post("/api/auth/forgot-password").send({ email });
};

describe("correctif3 point 3 : outbox et plafond", () => {
  it("plafond 2000 atomique : 1999 en file + 20 envois concurrents, un seul passe", async () => {
    quiet();
    await fillQueue(1999);
    const sent: string[] = [];
    const sender: MailSender = { enabled: true, async send(m) { sent.push(m.to[0]!.email); } };
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, (_, i) => sendDirect(sender, "notice", [msg(`c${i}@test.local`)], `conc:${i}`))
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(
      results.filter((r) => r.status === "rejected" && String((r as PromiseRejectedResult).reason).includes("MAIL_QUEUE_FULL"))
    ).toHaveLength(19);
    expect(sent).toHaveLength(1);
    expect(await queued()).toBe(1999);
  });

  it("lot sendDirect atomique : un lot de 2 qui ne tient pas ne laisse aucune ligne du lot", async () => {
    quiet();
    await fillQueue(1999);
    const sender: MailSender = { enabled: true, async send() {} };
    await expect(
      sendDirect(sender, "quittance", [msg("a@test.local"), msg("b@test.local")], "lot:1")
    ).rejects.toThrow("MAIL_QUEUE_FULL");
    expect(await prisma.mailOutbox.count({ where: { label: "quittance", status: { not: "FAILED" } } })).toBe(0);
    expect(await queued()).toBe(1999);
    const traces = await prisma.mailOutbox.findMany({ where: { lastError: "MAIL_QUEUE_FULL" } });
    expect(traces.map((t) => t.toEmail).sort()).toEqual(["a@test.local", "b@test.local"]);
  });

  it("file pleine : les alias +tag ne créent aucun compte et ne consomment aucun quota", async () => {
    quiet();
    await seedVisibleEstablishment();
    await fillQueue(2000);
    for (let i = 1; i <= 3; i++) expect((await register(`victime+${i}@test.local`)).body).toEqual({ ok: true });
    expect(await prisma.user.count()).toBe(0);
    expect(await prisma.authMailQuota.count()).toBe(0);
    expect(await prisma.mailOutbox.count({ where: { lastError: "MAIL_QUEUE_FULL" } })).toBe(1);
  });

  it("file pleine : un lien existant n’est pas roté, ni par register ni par forgot-password", async () => {
    quiet();
    await seedVisibleEstablishment();
    const guest = await prisma.user.create({
      data: {
        email: "invite@test.local", passwordHash: "x", isGuest: true, selfRegistered: true,
        passwordSetupSeed: "seed-invite", passwordSetupTokenHash: "hash-invite",
        passwordSetupExpires: new Date(Date.now() + 5 * 60_000)
      }
    });
    const client = await createClient("client@test.local");
    await prisma.user.update({
      where: { id: client.id },
      data: { passwordSetupSeed: "seed-client", passwordSetupTokenHash: "hash-client", passwordSetupExpires: new Date(Date.now() + 5 * 60_000) }
    });
    await fillQueue(2000);
    await register("invite@test.local");
    await forgot("client@test.local");
    expect((await prisma.user.findUniqueOrThrow({ where: { id: guest.id } })).passwordSetupTokenHash).toBe("hash-invite");
    expect((await prisma.user.findUniqueOrThrow({ where: { id: client.id } })).passwordSetupTokenHash).toBe("hash-client");
    expect(await prisma.authMailQuota.count()).toBe(0);
  });

  it("rollback lien : un envoi refusé restaure l’ancien lien, sauf si un lien plus récent l’a remplacé", async () => {
    const client = await createClient("lien@test.local");
    await prisma.user.update({
      where: { id: client.id },
      data: { passwordSetupSeed: "ancien-seed", passwordSetupTokenHash: "ancien-hash", passwordSetupExpires: new Date(Date.now() + 5 * 60_000) }
    });
    const issued = await issueSetupLink(client.id, H, { rotate: true });
    expect(issued.token).toBeTruthy();
    expect((await prisma.user.findUniqueOrThrow({ where: { id: client.id } })).passwordSetupTokenHash).not.toBe("ancien-hash");
    await issued.rollback();
    const restored = await prisma.user.findUniqueOrThrow({ where: { id: client.id } });
    expect(restored.passwordSetupTokenHash).toBe("ancien-hash");
    expect(restored.passwordSetupSeed).toBe("ancien-seed");

    const first = await issueSetupLink(client.id, H, { rotate: true });
    const firstHash = (await prisma.user.findUniqueOrThrow({ where: { id: client.id } })).passwordSetupTokenHash;
    const second = await issueSetupLink(client.id, H, { rotate: true });
    const secondHash = (await prisma.user.findUniqueOrThrow({ where: { id: client.id } })).passwordSetupTokenHash;
    await first.rollback();
    // Le rollback du premier n’écrase pas le lien plus récent.
    expect((await prisma.user.findUniqueOrThrow({ where: { id: client.id } })).passwordSetupTokenHash).toBe(secondHash);
    await second.rollback();
    expect((await prisma.user.findUniqueOrThrow({ where: { id: client.id } })).passwordSetupTokenHash).toBe(firstHash);
  });

  it("rollback code : un second code non parti ne détruit pas le premier, quota rendu", async () => {
    quiet();
    await seedVisibleEstablishment();
    const stay = { startDate: "2030-06-10", endDate: "2030-06-12", name: "V", email: "code@test.local", phone: "0611111111" };
    const ask = () => {
      resetRateLimitBuckets();
      return httpClient().post("/api/public/booking-request").send(stay);
    };
    expect((await ask()).status).toBe(200);
    const code = /\b(\d{6})\b/.exec(getTestMailOutbox()[0]!.text)![1];
    await fillQueue(2000);
    expect((await ask()).status).toBe(502);
    await prisma.mailOutbox.deleteMany({ where: { label: "filler" } });
    const res = await httpClient().post("/api/public/booking-request").send({ ...stay, verificationCode: code });
    expect(res.status).toBe(200);
  });

  it("issueEmailCode rend un rollback qui restaure le code précédent et le quota", async () => {
    const email = "direct@test.local";
    const first = await issueEmailCode(email);
    const second = await issueEmailCode(email);
    await second.rollback();
    const row = await prisma.emailProof.findUniqueOrThrow({ where: { email } });
    expect(row.codeHash).toBe(hashEmailCode(email, first.code));
    const quota = await prisma.authMailQuota.findFirstOrThrow();
    expect(quota.sends).toBe(1);
    expect(hashEmailCode(email, first.code)).not.toBe(createHash("sha256").update(`${email}:${first.code}`).digest("hex"));
  });

  it("sendConfirmed concurrent : un seul envoi, un vrai, un faux", async () => {
    let sends = 0;
    let release = () => {};
    const barrier = new Promise<void>((r) => (release = r));
    const service = svc({
      enabled: true,
      async send() {
        sends++;
        await barrier;
      }
    });
    const notice = { to: "r@test.local", subject: "S", text: "T", event: "conc-confirmed" };
    const both = Promise.all([service.sendNotice(notice), service.sendNotice(notice)]);
    for (let i = 0; i < 50 && sends === 0; i++) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 100));
    release();
    const results = await both;
    expect(sends).toBe(1);
    expect(results.sort()).toEqual([false, true]);
  });

  it("sendConfirmed : un HELD sous bail n’est pas renvoyé, un HELD expiré est repris une fois", async () => {
    const { state, service } = mailer();
    const key = sha256("notice-confirmed|held:1|r@test.local");
    const held = await prisma.mailOutbox.create({
      data: {
        label: "notice-confirmed", toEmail: "r@test.local", subject: "S", text: "", html: "", payload: "x",
        status: "HELD", idempotencyKey: key, nextAttemptAt: new Date(Date.now() + H)
      }
    });
    expect(await service.sendNotice({ to: "r@test.local", subject: "S", text: "T", event: "held:1" })).toBe(false);
    expect(state.sent).toHaveLength(0);
    await prisma.mailOutbox.update({ where: { id: held.id }, data: { nextAttemptAt: new Date(Date.now() - 1000) } });
    expect(await service.sendNotice({ to: "r@test.local", subject: "S", text: "T", event: "held:1" })).toBe(true);
    expect(state.sent).toEqual(["r@test.local"]);
    expect(await prisma.mailOutbox.count()).toBe(0);
  });

  it("copropriétaire injoignable : alerte admin confirmée avant que le compteur avance", async () => {
    quiet();
    const w = await createOwnerA();
    const co = await prisma.owner.create({ data: { firstName: "C", lastName: "O", email: null } });
    await prisma.establishmentOwner.create({ data: { establishmentId: w.lodging.id, ownerId: co.id } });
    await prisma.establishment.update({ where: { id: w.lodging.id }, data: { calendarUpdatedAt: new Date(Date.now() - 800 * H) } });
    const { state, service } = mailer();
    state.down = (to) => to === ADMIN;
    await runComplianceJobs(service);
    expect(state.sent).toEqual([w.owner.email]);
    expect((await prisma.establishment.findUniqueOrThrow({ where: { id: w.lodging.id } })).calendarReminderCount).toBe(0);
    state.down = () => false;
    await runComplianceJobs(service, new Date(Date.now() + H));
    expect(state.sent).toEqual([w.owner.email, ADMIN]);
    expect((await prisma.establishment.findUniqueOrThrow({ where: { id: w.lodging.id } })).calendarReminderCount).toBe(1);
  });

  it("alertUnreachableOwners : traces identifiées par propriétaire et événement, dédupliquées", async () => {
    quiet();
    const owners = [
      { id: "owner-1", email: null },
      { id: "owner-2", email: "pas-une-adresse" },
      { id: "owner-3", email: "ok@test.local" }
    ];
    await alertUnreachableOwners("quittance", owners, "Copie de quittance", "quittance:evt1");
    await alertUnreachableOwners("quittance", owners, "Copie de quittance", "quittance:evt1");
    await settleDispatches();
    const traces = await prisma.mailOutbox.findMany({ where: { status: "FAILED" }, orderBy: { toEmail: "asc" } });
    expect(traces).toHaveLength(2);
    expect(traces.map((t) => t.toEmail)).toEqual(["", "pas-une-adresse"]);
    expect(new Set(traces.map((t) => t.idempotencyKey)).size).toBe(2);
  });

  it("quittance réservation : copie copropriétaire injoignable signalée une seule fois malgré le rejeu", async () => {
    quiet();
    const w = await createOwnerA();
    const co = await prisma.owner.create({ data: { firstName: "C", lastName: "O", email: null } });
    await prisma.establishmentOwner.create({ data: { establishmentId: w.lodging.id, ownerId: co.id } });
    const c = await createClient();
    const agent = await loginCookieClient(w.owner);
    const past = await prisma.booking.create({
      data: { establishmentId: w.lodging.id, userId: c.id, startDate: new Date("2026-01-01"), endDate: new Date("2026-01-05"), status: "CONFIRMED" }
    });
    const q = {
      bailleurName: "B", bailleurAddress: "1 rue", bailleurPhone: "0102030405", bailleurEmail: w.owner.email, tenantName: "Loc", logement: "L",
      periodFrom: "2026-01-01", periodTo: "2026-01-05", rentCents: 50000, chargesCents: 0, receivedCents: 50000, paymentDate: "2026-01-01",
      paymentMethod: "virement", place: "Sète", issueDate: "2026-01-06", feeLines: []
    };
    expect((await agent.post(`/api/admin/bookings/${past.id}/quittance`).send(q)).status).toBe(200);
    expect((await agent.post(`/api/admin/bookings/${past.id}/quittance`).send(q)).status).toBe(200);
    await settleDispatches();
    expect(getTestMailOutbox().filter((m) => m.to[0]!.email === c.email)).toHaveLength(1);
    expect(await prisma.mailOutbox.count({ where: { status: "FAILED", label: "quittance" } })).toBe(1);
  });

  it("heure glissante chat : pas de second e-mail juste après la frontière d’heure", async () => {
    const w = await createOwnerA();
    const c = await createClient();
    vi.useFakeTimers({ toFake: ["Date"] });
    const boundary = Math.ceil(Date.now() / H) * H;
    vi.setSystemTime(boundary - 60_000);
    const conv = await prisma.conversation.create({ data: { clientId: c.id, establishmentId: w.lodging.id } });
    const client = await loginCookieClient(c);
    const toOwner = () => getTestMailOutbox().filter((m) => m.to[0]!.email === w.owner.email);
    await client.post(`/api/chat/messages/${conv.id}`).send({ body: "m1" });
    await settleDispatches();
    expect(toOwner()).toHaveLength(1);
    vi.setSystemTime(boundary + 60_000);
    await client.post(`/api/chat/messages/${conv.id}`).send({ body: "m2" });
    await settleDispatches();
    expect(toOwner()).toHaveLength(1);
    vi.setSystemTime(boundary - 60_000 + H + 60_000);
    await client.post(`/api/chat/messages/${conv.id}`).send({ body: "m3" });
    await settleDispatches();
    expect(toOwner()).toHaveLength(2);
  });

  it("dedupeMs : fenêtre glissante, FAILED renvoyable, doublon PENDING supprimé", async () => {
    quiet();
    const { state, service } = mailer();
    vi.useFakeTimers({ toFake: ["Date"] });
    const t0 = Date.now();
    const notice = { to: "r@test.local", subject: "S", text: "T", event: "glissant", dedupeMs: H };
    expect(await service.sendNotice(notice)).toBe(true);
    vi.setSystemTime(t0 + H - 60_000);
    expect(await service.sendNotice(notice)).toBe(true);
    expect(state.sent).toHaveLength(1);
    vi.setSystemTime(t0 + H + 60_000);
    expect(await service.sendNotice(notice)).toBe(true);
    expect(state.sent).toHaveLength(2);
    const sentRow = await prisma.mailSent.findFirstOrThrow();
    expect(sentRow.sentAt.getTime()).toBeGreaterThan(t0 + H);

    // FAILED avec événement dedupe : renvoi autorisé une fois la fenêtre passée.
    const key = sha256("notice-confirmed|glissant|r@test.local");
    await prisma.mailSent.updateMany({ data: { sentAt: new Date(Date.now() - 2 * H) } });
    await prisma.mailOutbox.create({
      data: { label: "notice-confirmed", toEmail: "r@test.local", subject: "S", text: "", html: "", status: "FAILED", lastError: "down", idempotencyKey: key, nextAttemptAt: new Date() }
    });
    expect(await service.sendNotice(notice)).toBe(true);
    expect(state.sent).toHaveLength(3);

    // Doublon PENDING alors que l’envoi récent est prouvé : supprimé, pas renvoyé.
    await prisma.mailOutbox.create({
      data: { label: "notice-confirmed", toEmail: "r@test.local", subject: "S", text: "", html: "", payload: "x", status: "PENDING", idempotencyKey: key, nextAttemptAt: new Date(Date.now() + H) }
    });
    expect(await service.sendNotice(notice)).toBe(true);
    expect(state.sent).toHaveLength(3);
    expect(await prisma.mailOutbox.count()).toBe(0);
  });

  it("empreinte quittance : signature, adresse et copies font partie de l’empreinte", async () => {
    const { state, service } = mailer();
    const pngA = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEklEQVQImWP4z8DwHxkzkC4AADxAH+HdRw9wAAAAAElFTkSuQmCC", "base64");
    const pngB = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWNgYPj/HxWTLAAAHGAf4ah9/4IAAAAASUVORK5CYII=", "base64");
    const base = {
      to: "g@test.local", bailleurName: "B", bailleurAddress: "1 rue", bailleurPhone: "0102030405", bailleurEmail: "b@test.local",
      tenantName: "Loc", logement: "L", periodFrom: "2026-01-01", periodTo: "2026-01-31", rentCents: 50000, chargesCents: 0,
      receivedCents: 50000, paymentDate: "2026-01-05", paymentMethod: "virement", place: "Sète", issueDate: "2026-01-06", feeLines: [],
      signatures: [{ png: pngA, caption: "B", role: "Propriétaire" }]
    };
    const count = (to: string) => state.sent.filter((s) => s === to).length;
    await service.sendQuittance(base);
    await service.sendQuittance(base);
    expect(count("g@test.local")).toBe(1);
    await service.sendQuittance({ ...base, signatures: [{ png: pngB, caption: "B", role: "Propriétaire" }] });
    expect(count("g@test.local")).toBe(2);
    await service.sendQuittance({ ...base, bailleurAddress: "2 rue" });
    expect(count("g@test.local")).toBe(3);
    await service.sendQuittance({ ...base, copies: [{ email: "o@test.local", name: "O" }] });
    expect(count("o@test.local")).toBe(1);
    expect(count("g@test.local")).toBe(3);
    await service.sendQuittance({ ...base, copies: [{ email: "o@test.local", name: "O Renommé" }] });
    expect(count("o@test.local")).toBe(2);
    expect(count("g@test.local")).toBe(3);
  });

  it("quittance mensuelle : le même envoi rejoué ne part qu’une fois, trace copropriétaire unique", async () => {
    quiet();
    const w = await createOwnerB();
    await prisma.establishment.update({ where: { id: w.lodging.id }, data: { rentalKind: "UNFURNISHED_MONTHLY" } });
    const co = await prisma.owner.create({ data: { firstName: "C", lastName: "O", email: null } });
    await prisma.establishmentOwner.create({ data: { establishmentId: w.lodging.id, ownerId: co.id } });
    const tenant = await prisma.monthlyTenant.create({
      data: { establishmentId: w.lodging.id, name: "Locataire B", firstName: "Loc", lastName: "B", email: "locataire-b@test.local", leaseStart: new Date("2026-01-01T00:00:00.000Z") }
    });
    const admin = await createAdmin();
    await prisma.user.update({ where: { id: admin.id }, data: { activeEstablishmentId: w.lodging.id } });
    const agent = await loginCookieClient(admin);
    const body = {
      establishmentId: w.lodging.id, tenantId: tenant.id, tenantEmail: "locataire-b@test.local",
      bailleurName: "Bailleur", bailleurAddress: "1 rue Test", bailleurPhone: "0102030405", bailleurEmail: "bailleur@test.local",
      tenantName: "Locataire B", logement: "Logement B", periodFrom: "2026-01-01", periodTo: "2026-01-31",
      rentCents: 50000, chargesCents: 0, receivedCents: 50000, paymentDate: "2026-01-05",
      paymentMethod: "virement", place: "Paris", issueDate: "2026-01-06", feeLines: []
    };
    expect((await agent.post("/api/admin/establishments/monthly-quittance").send(body)).status).toBe(200);
    expect((await agent.post("/api/admin/establishments/monthly-quittance").send(body)).status).toBe(200);
    await settleDispatches();
    expect(getTestMailOutbox().filter((m) => m.to[0]!.email === "locataire-b@test.local")).toHaveLength(1);
    expect(await prisma.mailOutbox.count({ where: { status: "FAILED", label: "quittance" } })).toBe(1);
  });

  it("HELD sans événement expiré : payload effacé même SMTP désactivé ; HELD avec événement repris", async () => {
    quiet();
    const code = await prisma.mailOutbox.create({
      data: {
        label: "notice-confirmed", toEmail: "r@test.local", subject: "Votre code", text: "", html: "", payload: "code-chiffre",
        status: "HELD", nextAttemptAt: new Date(Date.now() - 1000)
      }
    });
    const off = svc({ enabled: false, async send() {} });
    await off.retryOutbox(new Date());
    const cleared = await prisma.mailOutbox.findUniqueOrThrow({ where: { id: code.id } });
    expect(cleared.status).toBe("FAILED");
    expect(cleared.payload).toBeNull();
    expect(cleared.lastError).toBe("MAIL_INTERRUPTED");

    const key = sha256("notice|held-retry|r@test.local");
    await prisma.mailOutbox.create({
      data: {
        label: "notice", toEmail: "r@test.local", subject: "S", text: "corps", html: "<p>corps</p>",
        status: "HELD", idempotencyKey: key, nextAttemptAt: new Date(Date.now() - 1000)
      }
    });
    const { state, service } = mailer();
    await service.retryOutbox(new Date());
    expect(state.sent).toEqual(["r@test.local"]);
    expect(await prisma.mailOutbox.count({ where: { status: "HELD" } })).toBe(0);
  });

  it("alertLostMail dédupliquée par label, événement et destinataire", async () => {
    await alertLostMail("notice", new Error("down"), "evt:1", "r@test.local");
    await alertLostMail("notice", new Error("down"), "evt:1", "r@test.local");
    await alertLostMail("notice", new Error("down"), "evt:2", "r@test.local");
    const traces = await prisma.mailOutbox.findMany({ where: { status: "FAILED" } });
    expect(traces).toHaveLength(2);
    expect(traces.every((t) => t.toEmail === "r@test.local")).toBe(true);
  });

  it("canonisation des boîtes pour les plafonds", () => {
    const cases: Array<[string, string]> = [
      ["Victime+tag@Example.COM.", "victime@example.com"],
      ["a.b+tag@gmail.com", "ab@gmail.com"],
      ["a.b@googlemail.com", "ab@gmail.com"],
      ["user+tag@icloud.com", "user@icloud.com"],
      ["user@me.com", "user@icloud.com"],
      ["user+tag@mac.com", "user@icloud.com"],
      ["user@proton.me", "user@proton.me"],
      ["user+tag@protonmail.com", "user@proton.me"],
      ["user@pm.me", "user@proton.me"],
      ["user@outlook.com", "user@outlook.com"],
      ["user@hotmail.com", "user@hotmail.com"],
      ["user@münchen.de", "user@xn--mnchen-3ya.de"],
      ["cafe\u0301@test.local", "café@test.local"],
      ["user@EXAMPLE.com..", "user@example.com"]
    ];
    for (const [input, expected] of cases) expect(canonicalMailbox(input), input).toBe(expected);
    expect(canonicalMailbox("user@outlook.com")).not.toBe(canonicalMailbox("user@hotmail.com"));
  });

  it("purge des invités auto-inscrits anciens sans traces", async () => {
    quiet();
    const old = new Date(Date.now() - 40 * 24 * H);
    const stale = await prisma.user.create({
      data: { email: "vieux@test.local", passwordHash: "x", isGuest: true, selfRegistered: true, createdAt: old }
    });
    const recent = await prisma.user.create({
      data: { email: "recent@test.local", passwordHash: "x", isGuest: true, selfRegistered: true }
    });
    const w = await createOwnerA();
    const traced = await prisma.user.create({
      data: { email: "trace@test.local", passwordHash: "x", isGuest: true, selfRegistered: true, createdAt: old }
    });
    await prisma.booking.create({
      data: { establishmentId: w.lodging.id, userId: traced.id, startDate: new Date("2026-01-01"), endDate: new Date("2026-01-05"), status: "CANCELLED" }
    });
    const { service } = mailer();
    await runComplianceJobs(service);
    expect(await prisma.user.findUnique({ where: { id: stale.id } })).toBeNull();
    expect(await prisma.user.findUnique({ where: { id: recent.id } })).not.toBeNull();
    expect(await prisma.user.findUnique({ where: { id: traced.id } })).not.toBeNull();
  });
});
