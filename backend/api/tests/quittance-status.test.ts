import { afterEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/infra/db.js";
import { MailService } from "../src/modules/mail/mail.service.js";
import { createAdmin, createOwnerB } from "./factories.js";
import { loginCookieClient } from "./http.js";

function quittanceBody(establishmentId: string, tenantId: string) {
  return {
    establishmentId,
    tenantId,
    tenantEmail: "locataire-b@test.local",
    bailleurName: "Bailleur",
    bailleurAddress: "1 rue Test",
    bailleurPhone: "0102030405",
    bailleurEmail: "bailleur@test.local",
    tenantName: "Locataire B",
    logement: "Logement B",
    periodFrom: "2026-01-01",
    periodTo: "2026-01-31",
    rentCents: 50000,
    chargesCents: 0,
    receivedCents: 50000,
    paymentDate: "2026-01-05",
    paymentMethod: "virement",
    place: "Paris",
    issueDate: "2026-01-06",
    feeLines: []
  };
}

async function seedMonthlyWorld() {
  const lodging = await createOwnerB();
  await prisma.establishment.update({
    where: { id: lodging.lodging.id },
    data: { rentalKind: "UNFURNISHED_MONTHLY" }
  });
  const tenant = await prisma.monthlyTenant.create({
    data: {
      establishmentId: lodging.lodging.id,
      name: "Locataire B",
      firstName: "Loc",
      lastName: "B",
      email: "locataire-b@test.local",
      leaseStart: new Date("2026-01-01T00:00:00.000Z")
    }
  });
  const admin = await createAdmin();
  await prisma.user.update({
    where: { id: admin.id },
    data: { activeEstablishmentId: lodging.lodging.id }
  });
  return { lodging, tenant, admin };
}

describe("statut des quittances mensuelles", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("enregistre la quittance en attente avant l’envoi, puis en échec si le mail échoue", async () => {
    const world = await seedMonthlyWorld();
    const agent = await loginCookieClient(world.admin);
    let statusDuringSend: string | undefined;

    vi.spyOn(MailService.prototype, "sendQuittance").mockImplementation(async () => {
      const row = await prisma.quittance.findFirst({ orderBy: { createdAt: "desc" } });
      statusDuringSend = row?.status;
      const err = new Error("MAIL_DISABLED");
      err.name = "MAIL_DISABLED";
      throw err;
    });

    const res = await agent
      .post("/api/admin/establishments/monthly-quittance")
      .send(quittanceBody(world.lodging.lodging.id, world.tenant.id));

    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: "MAIL_DISABLED" });
    expect(statusDuringSend).toBe("PENDING");

    const saved = await prisma.quittance.findFirst({ orderBy: { createdAt: "desc" } });
    expect(saved).not.toBeNull();
    expect(saved?.status).toBe("FAILED");
    expect(await prisma.rentReceipt.count()).toBe(0);
  });

  it("passe la quittance à envoyée après un envoi réussi", async () => {
    const world = await seedMonthlyWorld();
    const agent = await loginCookieClient(world.admin);
    vi.spyOn(MailService.prototype, "sendQuittance").mockResolvedValue(undefined);

    const res = await agent
      .post("/api/admin/establishments/monthly-quittance")
      .send(quittanceBody(world.lodging.lodging.id, world.tenant.id));

    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);

    const saved = await prisma.quittance.findFirst({ orderBy: { createdAt: "desc" } });
    expect(saved?.status).toBe("SENT");
    expect(await prisma.rentReceipt.count()).toBe(1);
  });
});
