import { afterEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/infra/db.js";
import * as mailInfra from "../src/infra/mail.js";
import type { MailSender, SendMailInput } from "../src/infra/mail.js";
import { MailService } from "../src/modules/mail/mail.service.js";
import { PrismaSettingsRepository } from "../src/modules/settings/settings.repository.js";
import { runComplianceJobs } from "../src/modules/compliance/complianceJobs.js";
import { createAdmin, createClient, createOwnerA, createOwnerB } from "./factories.js";
import { httpClient, loginCookieClient } from "./http.js";
import { getTestMailOutbox } from "./testMail.js";

const H = 3600_000;

function flaky() {
  const state = { down: true, sent: [] as SendMailInput[] };
  const sender: MailSender = {
    enabled: true,
    async send(input) {
      if (state.down) throw new Error(`smtp down for ${input.to[0]?.email}`);
      state.sent.push(input);
    }
  };
  return { state, service: new MailService(sender, new PrismaSettingsRepository(prisma)) };
}

const booking = (establishmentId: string, userId: string, respondBy: Date) =>
  prisma.booking.create({
    data: { establishmentId, userId, startDate: new Date("2030-06-10"), endDate: new Date("2030-06-12"), status: "PENDING", respondBy }
  });

const outboxRows = () => prisma.$queryRawUnsafe<Array<{ status: string; attempts: number; toEmail: string; text: string }>>('SELECT * FROM "MailOutbox" WHERE "lastError" <> \'\'');
const until = async (fn: () => Promise<boolean>) => {
  for (let i = 0; i < 50; i++) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error("timeout");
};
const quiet = () => vi.spyOn(console, "error").mockImplementation(() => {});

afterEach(() => vi.restoreAllMocks());

describe("lot2.1 E2 outbox", () => {
  it("E2 : un échec est journalisé sans adresse, mis en file puis renvoyé une seule fois", async () => {
    const log = quiet();
    const { state, service } = flaky();
    service.notifyBookingCreated({ bookingId: "b1", startDate: new Date("2030-06-10"), endDate: new Date("2030-06-12"), status: "PENDING", guestEmail: "g@test.local" });
    await until(async () => (await outboxRows().catch(() => [])).length === 2);
    expect(log).toHaveBeenCalled();
    expect(JSON.stringify(log.mock.calls)).not.toContain("g@test.local");
    state.down = false;
    const later = new Date(Date.now() + 2 * H);
    await Promise.all([service.retryOutbox(later), service.retryOutbox(later)]);
    await service.retryOutbox(new Date(Date.now() + 4 * H));
    expect(state.sent).toHaveLength(2);
    expect(await outboxRows()).toHaveLength(0);
  });

  it("E2 : après épuisement des essais l’échec est visible de l’admin seul, sans contenu", async () => {
    const log = quiet();
    const owner = await createOwnerA();
    const { service } = flaky();
    service.notifyNotice({ to: "g@test.local", subject: "S", text: "lien-secret" });
    await until(async () => (await outboxRows().catch(() => [])).length === 1);
    for (let i = 1; i <= 10; i++) await service.retryOutbox(new Date(Date.now() + i * 3 * H));
    const [row] = await outboxRows();
    expect(row!.status).toBe("FAILED");
    expect(row!.text).toBe("");
    expect(JSON.stringify(log.mock.calls)).toContain("[mail][alerte]");
    const admin = await loginCookieClient(await createAdmin());
    const res = await admin.get("/api/admin/mail-failures");
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(JSON.stringify(res.body)).not.toContain("lien-secret");
    expect((await (await loginCookieClient(owner.owner)).get("/api/admin/mail-failures")).status).toBe(403);
  });

  it("C4 : la suppression de compte vide la file d’e-mails de la personne", async () => {
    quiet();
    await createOwnerA();
    const client = await createClient("purge@test.local");
    const { service } = flaky();
    service.notifyNotice({ to: client.email, subject: "S", text: "T" });
    await until(async () => (await outboxRows().catch(() => [])).length === 1);
    const admin = await loginCookieClient(await createAdmin());
    expect((await admin.post(`/api/admin/users/${client.id}/delete-data`)).status).toBe(200);
    expect(await outboxRows()).toHaveLength(0);
  });

  it("R2 : l’expiration envoie un e-mail même quand l’échéance est constatée hors job", async () => {
    const owner = await createOwnerA();
    const client = await createClient();
    const b = await booking(owner.lodging.id, client.id, new Date(Date.now() - 1000));
    const agent = await loginCookieClient(owner.owner);
    const res = await agent.post(`/api/admin/bookings/${b.id}/status`).send({ status: "CONFIRMED" });
    expect(res.status).toBe(409);
    expect(getTestMailOutbox().some((m) => m.to[0]!.email === client.email)).toBe(true);
  });
});

describe("lot2.2/2.3 jobs", () => {
  it("R2 : la relance n’est comptée qu’après envoi confirmé", async () => {
    quiet();
    const owner = await createOwnerA();
    const client = await createClient();
    const b = await booking(owner.lodging.id, client.id, new Date(Date.now() + 2 * H));
    const { state, service } = flaky();
    await runComplianceJobs(service);
    expect((await prisma.booking.findUniqueOrThrow({ where: { id: b.id } })).reminderSentAt).toBeNull();
    state.down = false;
    await runComplianceJobs(service);
    await runComplianceJobs(service);
    expect((await prisma.booking.findUniqueOrThrow({ where: { id: b.id } })).reminderSentAt).not.toBeNull();
    expect(state.sent).toHaveLength(1);
  });

  it("verrou : deux exécutions simultanées n’envoient qu’une relance", async () => {
    const owner = await createOwnerA();
    await prisma.establishment.update({ where: { id: owner.lodging.id }, data: { calendarUpdatedAt: new Date(Date.now() - 800 * H) } });
    const { state, service } = flaky();
    state.down = false;
    await Promise.all([runComplianceJobs(service), runComplianceJobs(service)]);
    expect(state.sent).toHaveLength(1);
    expect((await prisma.establishment.findUniqueOrThrow({ where: { id: owner.lodging.id } })).calendarReminderCount).toBe(1);
  });

  it("isolation : une ligne en erreur ne bloque ni les suivantes ni les autres jobs", async () => {
    const log = quiet();
    const owner = await createOwnerA();
    const client = await createClient();
    const bad = await booking(owner.lodging.id, client.id, new Date(Date.now() - H));
    await booking(owner.lodging.id, client.id, new Date(Date.now() - H));
    await prisma.establishment.update({ where: { id: owner.lodging.id }, data: { calendarUpdatedAt: new Date(Date.now() - 800 * H) } });
    const { state, service } = flaky();
    state.down = false;
    await prisma.$executeRawUnsafe(
      `CREATE FUNCTION lot2_poison() RETURNS trigger AS $$ BEGIN IF NEW.id = '${bad.id}' THEN RAISE EXCEPTION 'poison'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`
    );
    await prisma.$executeRawUnsafe('CREATE TRIGGER lot2_poison BEFORE UPDATE ON "Booking" FOR EACH ROW EXECUTE FUNCTION lot2_poison()');
    try {
      await runComplianceJobs(service);
    } finally {
      await prisma.$executeRawUnsafe("DROP FUNCTION lot2_poison() CASCADE");
    }
    expect(await prisma.booking.count({ where: { status: "EXPIRED" } })).toBe(1);
    expect((await prisma.establishment.findUniqueOrThrow({ where: { id: owner.lodging.id } })).calendarReminderCount).toBe(1);
    expect(JSON.stringify(log.mock.calls)).toContain("poison");
  });

  it("P2 : propriétaire sans e-mail signalé une fois à l’admin, l’alerte vaut avis initial", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const owner = await createOwnerA();
    await prisma.owner.update({ where: { id: owner.ownerProfileId }, data: { email: null } });
    await prisma.establishment.update({ where: { id: owner.lodging.id }, data: { calendarUpdatedAt: new Date(Date.now() - 800 * H) } });
    const { state, service } = flaky();
    state.down = false;
    await runComplianceJobs(service);
    await runComplianceJobs(service, new Date(Date.now() + H));
    expect(state.sent).toHaveLength(1);
    expect(state.sent[0]!.to[0]!.email).toBe("admin-test@example.test");
    const row = await prisma.establishment.findUniqueOrThrow({ where: { id: owner.lodging.id } });
    expect(row.calendarReminderCount).toBe(1);
    expect(row.publicationStatus).toBe("PUBLISHED");
  });
});

describe("lot2.4 injection et quittances", () => {
  it("F2 : le HTML d’un nom de logement est échappé dans l’e-mail de signalement", async () => {
    const owner = await createOwnerA();
    await prisma.establishment.update({ where: { id: owner.lodging.id }, data: { name: '<a href="https://evil.test">clic</a>\nligne' } });
    await httpClient().post(`/api/public/establishments/${owner.lodging.id}/report`).send({ reason: "Annonce trompeuse" });
    const html = getTestMailOutbox()[0]!.html;
    expect(html).not.toContain("<a ");
    expect(html).toContain("&lt;a");
    expect(html).toContain("<br/>");
  });

  it("destinataires structurés : adresses multiples ou injectées refusées, nom neutralisé", () => {
    const build = (mailInfra as unknown as { buildSmtpMessage: (f: unknown, i: unknown) => { to: unknown; subject: string } }).buildSmtpMessage;
    const from = { email: "no@x.fr", name: "X" };
    const base = { subject: "a\r\nBcc: z@z.fr", html: "", text: "" };
    for (const email of ["a@x.fr,b@y.fr", "a@x.fr;b@y.fr", "<a@x.fr>", "a@x.fr\r\nBcc: z@z.fr", "nope"]) {
      expect(() => build(from, { ...base, to: [{ email }] })).toThrow();
    }
    const msg = build(from, { ...base, to: [{ email: "a@x.fr", name: 'Eve" <z@z.fr>,\r\n' }] });
    expect(msg.to).toEqual([{ address: "a@x.fr", name: expect.not.stringMatching(/[\r\n<>"]/) }]);
    expect(msg.subject).not.toMatch(/[\r\n]/);
  });

  async function world() {
    const w = await createOwnerB();
    await prisma.establishment.update({ where: { id: w.lodging.id }, data: { rentalKind: "UNFURNISHED_MONTHLY" } });
    const tenant = await prisma.monthlyTenant.create({ data: { establishmentId: w.lodging.id, name: "Loc", email: "loc@test.local" } });
    const agent = await loginCookieClient(w.owner);
    const body = {
      establishmentId: w.lodging.id, tenantId: tenant.id, tenantEmail: "loc@test.local", bailleurName: "B", bailleurAddress: "1 rue",
      bailleurPhone: "0102030405", bailleurEmail: "libre@evil.test", tenantName: "Loc", logement: "L", periodFrom: "2026-01-01",
      periodTo: "2026-01-31", rentCents: 50000, chargesCents: 0, receivedCents: 50000, paymentDate: "2026-01-05",
      paymentMethod: "virement", place: "Sète", issueDate: "2026-01-06", feeLines: []
    };
    return { agent, body, tenant };
  }
  const url = "/api/admin/establishments/monthly-quittance";

  it("M2 : quittance refusée vers une adresse libre, par toutes les variantes", async () => {
    const { agent, body, tenant } = await world();
    const spy = vi.spyOn(MailService.prototype, "sendQuittance").mockResolvedValue(undefined);
    const occ = { tenantId: tenant.id, tenantName: "Loc", tenantEmail: "libre@evil.test", rentCents: 50000, chargesCents: 0, receivedCents: 50000 };
    for (const variant of [
      { ...body, tenantEmail: "libre@evil.test" },
      { ...body, occupants: [occ] },
      { ...body, splitByTenant: true, occupants: [{ ...occ, tenantEmail: "loc@test.local" }, occ] }
    ]) {
      const res = await agent.post(url).send(variant);
      expect(res.status).toBe(400);
      expect(res.body.error).toBe("QUITTANCE_RECIPIENT");
    }
    expect(spy).not.toHaveBeenCalled();
    const res = await agent.post(url).send(body);
    expect(res.status).toBe(200);
    expect(res.body.owners).toEqual(["owner-b@test.local"]);
  });

  it("pièces jointes : contenu réel vérifié et volume total plafonné", async () => {
    const { agent, body } = await world();
    const spy = vi.spyOn(MailService.prototype, "sendQuittance").mockResolvedValue(undefined);
    const send = () => agent.post(url).field("payload", JSON.stringify(body));
    const fake = await send().attach("attachments", Buffer.from("<html><script>x</script></html>"), { filename: "a.pdf", contentType: "application/pdf" });
    expect(fake.body.error).toBe("ATTACHMENT_TYPE");
    const pdf = (n: number) => Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(n)]);
    const big = await send()
      .attach("attachments", pdf(6_000_000), { filename: "a.pdf", contentType: "application/pdf" })
      .attach("attachments", pdf(6_000_000), { filename: "b.pdf", contentType: "application/pdf" });
    expect(big.body.error).toBe("ATTACHMENT_TOO_LARGE");
    expect(spy).not.toHaveBeenCalled();
    const good = await send().attach("attachments", pdf(100), { filename: "a.pdf", contentType: "application/pdf" });
    expect(good.status).toBe(200);
  });
});
