import { describe, expect, it } from "vitest";
import { prisma } from "../src/infra/db.js";
import { createAdmin, createClient, createOwnerA, createOwnerB } from "./factories.js";
import { loginCookieClient } from "./http.js";

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

function previewBody(establishmentId: string, tenantId: string) {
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

async function seedScopeWorld() {
  const a = await createOwnerA();
  const b = await createOwnerB();
  await prisma.establishment.update({
    where: { id: b.lodging.id },
    data: { rentalKind: "UNFURNISHED_MONTHLY" }
  });
  await prisma.owner.update({
    where: { id: b.ownerProfileId },
    data: { signaturePng: TINY_PNG }
  });
  await prisma.owner.update({
    where: { id: a.ownerProfileId },
    data: { signaturePng: TINY_PNG }
  });

  const tenantB = await prisma.monthlyTenant.create({
    data: {
      establishmentId: b.lodging.id,
      name: "Locataire B",
      firstName: "Loc",
      lastName: "B",
      email: "locataire-b@test.local",
      leaseStart: new Date("2026-01-01T00:00:00.000Z")
    }
  });

  const stayB = await prisma.stayPromoRule.create({
    data: {
      establishmentId: b.lodging.id,
      validFrom: new Date("2026-01-01T00:00:00.000Z"),
      validToInclusive: new Date("2026-12-31T00:00:00.000Z"),
      minStayNights: 3,
      promoPercent: 10
    }
  });

  const mediaB = await prisma.portfolioMedia.create({
    data: {
      establishmentId: b.lodging.id,
      type: "image",
      s3Key: "logement-b/photo.jpg",
      title: "Photo B"
    }
  });

  const clientA = await createClient("client-a@test.local");
  const clientB = await createClient("client-b@test.local");
  await prisma.booking.create({
    data: {
      establishmentId: a.lodging.id,
      userId: clientA.id,
      startDate: new Date("2026-02-01T00:00:00.000Z"),
      endDate: new Date("2026-02-03T00:00:00.000Z"),
      status: "CONFIRMED"
    }
  });
  await prisma.booking.create({
    data: {
      establishmentId: b.lodging.id,
      userId: clientB.id,
      startDate: new Date("2026-03-01T00:00:00.000Z"),
      endDate: new Date("2026-03-03T00:00:00.000Z"),
      status: "CONFIRMED"
    }
  });
  await prisma.conversation.create({
    data: { clientId: clientB.id, establishmentId: b.lodging.id }
  });

  return { a, b, tenantB, stayB, mediaB, clientA, clientB };
}

describe("périmètre OWNER", () => {
  it("OWNER A ne voit ni ne modifie les données de B, et ne crée aucun ADMIN", async () => {
    const world = await seedScopeWorld();
    const agent = await loginCookieClient(world.a.owner);

    const directory = await agent.get("/api/admin/directory");
    expect(directory.status).toBe(200);
    const ownerIds = (directory.body.owners as Array<{ id: string }>).map((row) => row.id);
    const tenantIds = (directory.body.tenants as Array<{ id: string }>).map((row) => row.id);
    expect(ownerIds).toContain(world.a.ownerProfileId);
    expect(ownerIds).not.toContain(world.b.ownerProfileId);
    expect(tenantIds).not.toContain(world.tenantB.id);

    const owners = await agent.get("/api/admin/owners");
    expect(owners.status).toBe(200);
    expect((owners.body as Array<{ id: string }>).map((row) => row.id)).not.toContain(world.b.ownerProfileId);

    const clients = await agent.get("/api/admin/clients");
    expect(clients.status).toBe(200);
    const clientIds = (clients.body as Array<{ id: string }>).map((row) => row.id);
    expect(clientIds).toContain(world.clientA.id);
    expect(clientIds).not.toContain(world.clientB.id);

    expect((await agent.get("/api/admin/access-logs")).status).toBe(403);
    expect((await agent.post("/api/admin/portfolio/reorganize-folders")).status).toBe(403);

    const createAdminAccount = await agent.post("/api/admin/directory/owners").send({
      firstName: "Pirate",
      lastName: "Admin",
      email: "pirate-admin@test.local",
      phone: "",
      address: "",
      isCompany: false,
      companyName: "",
      account: {
        email: "pirate-admin@test.local",
        profileName: "Pirate",
        phone: "",
        role: "ADMIN",
        password: ""
      }
    });
    expect(createAdminAccount.status).toBe(403);
    expect(await prisma.user.findUnique({ where: { email: "pirate-admin@test.local" } })).toBeNull();

    expect(
      (
        await agent.post(`/api/admin/directory/owners/${world.b.ownerProfileId}/account`).send({
          email: "hijack-b@test.local",
          profileName: "Hijack",
          phone: "",
          role: "ADMIN",
          password: ""
        })
      ).status
    ).toBe(403);

    expect((await agent.get(`/api/admin/directory/owners/${world.b.ownerProfileId}/signature`)).status).toBe(404);
    expect(
      (
        await agent.put(`/api/admin/directory/owners/${world.b.ownerProfileId}/signature`).send({
          png: `data:image/png;base64,${TINY_PNG.toString("base64")}`
        })
      ).status
    ).toBe(403);
    expect((await agent.delete(`/api/admin/directory/owners/${world.b.ownerProfileId}/signature`)).status).toBe(403);

    expect(
      (
        await agent.patch(`/api/admin/directory/owners/${world.b.ownerProfileId}`).send({
          firstName: "Hack",
          lastName: "B",
          email: "",
          phone: "",
          address: "",
          isCompany: false,
          companyName: "",
          userId: "",
          account: null
        })
      ).status
    ).toBe(404);

    expect((await agent.patch(`/api/admin/owners/${world.b.ownerProfileId}`).send({
      firstName: "Hack",
      lastName: "B",
      email: "",
      phone: ""
    })).status).toBe(404);
    expect((await agent.delete(`/api/admin/owners/${world.b.ownerProfileId}`)).status).toBe(404);

    expect(
      (
        await agent.post("/api/admin/directory/tenants").send({
          firstName: "Intrus",
          lastName: "Tenant",
          email: "",
          phone: "",
          establishmentId: world.b.lodging.id,
          leaseStart: "2026-01-01",
          account: null
        })
      ).status
    ).toBe(404);

    expect((await agent.delete(`/api/admin/stay-promo-rules/${world.stayB.id}`)).status).toBe(404);
    expect(await prisma.stayPromoRule.findUnique({ where: { id: world.stayB.id } })).not.toBeNull();

    expect((await agent.patch(`/api/admin/portfolio/${world.mediaB.id}`).send({ title: "volé" })).status).toBe(404);
    expect((await agent.delete(`/api/admin/portfolio/${world.mediaB.id}`)).status).toBe(404);
    expect((await agent.post(`/api/admin/portfolio/${world.mediaB.id}/thumbnail`)).status).toBe(404);
    expect(await prisma.portfolioMedia.findUnique({ where: { id: world.mediaB.id } })).not.toBeNull();

    const preview = await agent.post("/api/admin/establishments/monthly-quittance/preview").send(
      previewBody(world.b.lodging.id, world.tenantB.id)
    );
    expect([403, 404]).toContain(preview.status);

    expect((await agent.get(`/api/admin/establishments/${world.b.lodging.id}/images`)).status).toBe(404);
    expect((await agent.post(`/api/admin/establishments/${world.b.lodging.id}/activate`)).status).toBe(404);
  });

  it("OWNER A peut lire et modifier sa propre signature", async () => {
    const world = await seedScopeWorld();
    const agent = await loginCookieClient(world.a.owner);
    const read = await agent.get(`/api/admin/directory/owners/${world.a.ownerProfileId}/signature`);
    expect(read.status).toBe(200);
    const save = await agent.put(`/api/admin/directory/owners/${world.a.ownerProfileId}/signature`).send({
      png: `data:image/png;base64,${TINY_PNG.toString("base64")}`
    });
    expect(save.status).toBe(200);
  });
});

describe("accès ADMIN", () => {
  it("ADMIN conserve directory, logs, clients, preview et suppression promo du logement courant", async () => {
    const world = await seedScopeWorld();
    const admin = await createAdmin();
    await prisma.user.update({
      where: { id: admin.id },
      data: { activeEstablishmentId: world.b.lodging.id }
    });
    const agent = await loginCookieClient(admin);

    expect((await agent.get("/api/admin/access-logs")).status).toBe(200);

    const directory = await agent.get("/api/admin/directory");
    expect(directory.status).toBe(200);
    expect((directory.body.owners as Array<{ id: string }>).map((row) => row.id)).toEqual(
      expect.arrayContaining([world.a.ownerProfileId, world.b.ownerProfileId])
    );

    const clients = await agent.get("/api/admin/clients");
    expect(clients.status).toBe(200);
    expect((clients.body as Array<{ id: string }>).map((row) => row.id)).toContain(world.clientB.id);

    const created = await agent.post("/api/admin/directory/owners").send({
      firstName: "Nouveau",
      lastName: "Admin",
      email: "nouvel-admin@test.local",
      phone: "",
      address: "",
      isCompany: false,
      companyName: "",
      account: {
        email: "nouvel-admin@test.local",
        profileName: "Nouvel Admin",
        phone: "",
        role: "ADMIN",
        password: ""
      }
    });
    expect(created.status).toBe(201);
    expect(await prisma.user.findUnique({ where: { email: "nouvel-admin@test.local" } })).not.toBeNull();

    expect((await agent.delete(`/api/admin/stay-promo-rules/${world.stayB.id}`)).status).toBe(200);
    expect((await agent.get(`/api/admin/directory/owners/${world.b.ownerProfileId}/signature`)).status).toBe(200);

    const preview = await agent.post("/api/admin/establishments/monthly-quittance/preview").send(
      previewBody(world.b.lodging.id, world.tenantB.id)
    );
    expect(preview.status).toBe(200);
    expect(String(preview.headers["content-type"])).toContain("application/pdf");
  });
});
