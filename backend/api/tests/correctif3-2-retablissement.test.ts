import type { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { prisma } from "../src/infra/db.js";
import { createAdmin, createOwnerA, createOwnerB } from "./factories.js";
import { loginCookieClient } from "./http.js";

const row = (id: string) => prisma.establishment.findUniqueOrThrow({ where: { id } });
const set = (id: string, data: Prisma.EstablishmentUpdateInput) => prisma.establishment.update({ where: { id }, data });
const verify = (ownerId: string) => prisma.owner.update({ where: { id: ownerId }, data: { identityVerifiedAt: new Date() } });
const unpaid = (ownerId: string) => prisma.ownerSubscription.create({ data: { ownerId, year: 2028, status: "HIDDEN" } });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Exécute `once` juste avant le premier updateMany établissement, puis restaure. */
function interleaveUpdateMany(once: () => Promise<void>) {
  const delegate = prisma.establishment as unknown as Record<string, unknown>;
  const original = (prisma.establishment.updateMany as (...a: unknown[]) => Promise<unknown>).bind(prisma.establishment);
  let done = false;
  delegate.updateMany = async (...args: unknown[]) => {
    if (!done) {
      done = true;
      await once();
    }
    return original(...args);
  };
  return () => {
    delegate.updateMany = original;
  };
}

async function setup() {
  const a = await createOwnerA();
  const b = await createOwnerB();
  const admin = await loginCookieClient(await createAdmin());
  const owner = await loginCookieClient(a.owner);
  return { a, b, id: a.lodging.id, ownerId: a.ownerProfileId, admin, owner };
}

/** Copropriétaire supplémentaire, sain sauf mention contraire. */
async function coOwner(establishmentId: string, opts: { verified?: boolean; unpaid?: boolean } = {}) {
  const co = await prisma.owner.create({
    data: { firstName: "Co", lastName: "Propriétaire", identityVerifiedAt: opts.verified === false ? null : new Date() }
  });
  await prisma.establishmentOwner.create({ data: { establishmentId, ownerId: co.id } });
  if (opts.unpaid) await unpaid(co.id);
  return co.id;
}

describe("correctif3-2 : suppression définitive pendant l’attente", () => {
  it("identité : propriétaire et admin refusés (409), sortie après vérification puis retrait", async () => {
    const s = await setup();
    await set(s.id, { publicationStatus: "HIDDEN", isVisible: false, identityRestoreStatus: "PUBLISHED", restoreVisible: true });
    for (const who of [s.owner, s.admin]) {
      const res = await who.delete(`/api/admin/establishments/${s.id}`);
      expect(res.status).toBe(409);
      expect(res.body.error).toBe("RESTORE_PENDING");
    }
    expect(await row(s.id)).toMatchObject({ publicationStatus: "HIDDEN", identityRestoreStatus: "PUBLISHED" });
    expect((await s.admin.post(`/api/admin/directory/owners/${s.ownerId}/verify-identity`)).status).toBe(200);
    expect(await row(s.id)).toMatchObject({ publicationStatus: "PUBLISHED", isVisible: true });
    expect((await s.admin.post(`/api/admin/establishments/${s.id}/withdraw`)).status).toBe(200);
    expect((await s.owner.delete(`/api/admin/establishments/${s.id}`)).status).toBe(200);
    expect(await prisma.establishment.findUnique({ where: { id: s.id } })).toBeNull();
  });

  it("impayé : propriétaire et admin refusés (409), sortie après règlement puis retrait", async () => {
    const s = await setup();
    await verify(s.ownerId);
    await unpaid(s.ownerId);
    await set(s.id, { publicationStatus: "HIDDEN", isVisible: false, hiddenForUnpaid: true, unpaidRestoreStatus: "PUBLISHED", restoreVisible: true });
    for (const who of [s.owner, s.admin]) {
      const res = await who.delete(`/api/admin/establishments/${s.id}`);
      expect(res.status).toBe(409);
      expect(res.body.error).toBe("RESTORE_PENDING");
    }
    expect((await s.admin.post(`/api/admin/owners/${s.ownerId}/subscription/paid`).send({ year: 2028 })).status).toBe(200);
    expect(await row(s.id)).toMatchObject({ publicationStatus: "PUBLISHED", isVisible: true, hiddenForUnpaid: false });
    expect((await s.admin.post(`/api/admin/establishments/${s.id}/withdraw`)).status).toBe(200);
    expect((await s.admin.delete(`/api/admin/establishments/${s.id}`)).status).toBe(200);
  });

  it("archivé depuis un état publié : suppression refusée, sortie après désarchivage puis retrait", async () => {
    const s = await setup();
    await verify(s.ownerId);
    await set(s.id, { publicationStatus: "HIDDEN", isVisible: false, archivedAt: new Date(), archivedStatus: "PUBLISHED", restoreVisible: true });
    for (const who of [s.owner, s.admin]) {
      const res = await who.delete(`/api/admin/establishments/${s.id}`);
      expect(res.status).toBe(409);
      expect(res.body.error).toBe("RESTORE_PENDING");
    }
    expect((await s.admin.post(`/api/admin/establishments/${s.id}/unarchive`)).status).toBe(200);
    expect(await row(s.id)).toMatchObject({ publicationStatus: "PUBLISHED", isVisible: true, archivedAt: null });
    expect((await s.admin.post(`/api/admin/establishments/${s.id}/withdraw`)).status).toBe(200);
    expect((await s.admin.delete(`/api/admin/establishments/${s.id}`)).status).toBe(200);
  });

  it("course : l’attente qui naît sous le verrou bloque la suppression déjà lancée", async () => {
    const s = await setup();
    await set(s.id, { publicationStatus: "HIDDEN", isVisible: false });
    let pending!: Promise<{ status: number; body: { error?: string } }>;
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Establishment" WHERE id = ${s.id} FOR UPDATE`;
      pending = s.admin.delete(`/api/admin/establishments/${s.id}`).then((r) => r);
      await wait(400);
      await tx.establishment.update({ where: { id: s.id }, data: { identityRestoreStatus: "PUBLISHED" } });
    });
    const res = await pending;
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("RESTORE_PENDING");
    expect(await row(s.id)).toMatchObject({ publicationStatus: "HIDDEN", identityRestoreStatus: "PUBLISHED" });
  });
});

describe("correctif3-2 : nature et commune pendant l’attente", () => {
  it.each([
    ["identité", { identityRestoreStatus: "PUBLISHED" as const }],
    ["impayé", { hiddenForUnpaid: true, unpaidRestoreStatus: "PUBLISHED" as const }],
    ["archivé publié", { archivedAt: new Date(), archivedStatus: "PUBLISHED" as const }]
  ])("%s : bascule mensuelle et commune vidée refusées, commune du périmètre acceptée", async (_cause, markers) => {
    const s = await setup();
    await set(s.id, { publicationStatus: "HIDDEN", isVisible: false, ...markers });
    const patch = (body: object) => s.owner.patch(`/api/admin/establishments/${s.id}`).send(body);
    const kind = await patch({ rentalKind: "UNFURNISHED_MONTHLY" });
    expect(kind.status).toBe(409);
    expect(kind.body.error).toBe("RENTAL_KIND_LOCKED");
    const cleared = await patch({ city: "" });
    expect(cleared.status).toBe(400);
    expect(cleared.body.error).toBe("CITY_OUT_OF_SCOPE");
    // Même refus par la route des réglages du logement actif.
    const viaSettings = await s.owner.put("/api/admin/settings").send({ city: "" });
    expect(viaSettings.status).toBe(400);
    expect(viaSettings.body.error).toBe("CITY_OUT_OF_SCOPE");
    expect((await patch({ city: "Sète" })).status).toBe(200);
    expect((await prisma.siteSettings.findUniqueOrThrow({ where: { establishmentId: s.id } })).city).toBe("Sète");
    expect((await row(s.id)).rentalKind).toBe("FURNISHED_TOURISM");
  });

  it("course : l’attente qui naît sous le verrou bloque la bascule mensuelle déjà lancée", async () => {
    const s = await setup();
    await set(s.id, { publicationStatus: "HIDDEN", isVisible: false });
    let pending!: Promise<{ status: number; body: { error?: string } }>;
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Establishment" WHERE id = ${s.id} FOR UPDATE`;
      pending = s.owner.patch(`/api/admin/establishments/${s.id}`).send({ rentalKind: "UNFURNISHED_MONTHLY" }).then((r) => r);
      await wait(400);
      await tx.establishment.update({ where: { id: s.id }, data: { identityRestoreStatus: "PUBLISHED" } });
    });
    const res = await pending;
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("RENTAL_KIND_LOCKED");
    expect(await row(s.id)).toMatchObject({ rentalKind: "FURNISHED_TOURISM", identityRestoreStatus: "PUBLISHED" });
  });
});

describe("correctif3-2 : détachement et rattachement de propriétaires", () => {
  it("détacher le non-vérifié rétablit l’état d’origine avec un copropriétaire sain", async () => {
    const s = await setup();
    await coOwner(s.id);
    await set(s.id, { publicationStatus: "HIDDEN", isVisible: false, identityRestoreStatus: "PUBLISHED", restoreVisible: true });
    expect((await s.admin.delete(`/api/admin/establishments/${s.id}/owners/${s.ownerId}`)).status).toBe(200);
    expect(await row(s.id)).toMatchObject({ publicationStatus: "PUBLISHED", isVisible: true, identityRestoreStatus: null });
  });

  it("détacher l’impayé rétablit l’état d’origine exact avec un copropriétaire sain", async () => {
    const s = await setup();
    await verify(s.ownerId);
    await unpaid(s.ownerId);
    await coOwner(s.id);
    await set(s.id, { publicationStatus: "HIDDEN", isVisible: false, hiddenForUnpaid: true, unpaidRestoreStatus: "PENDING_WITHDRAWAL", restoreVisible: false });
    expect((await s.admin.delete(`/api/admin/establishments/${s.id}/owners/${s.ownerId}`)).status).toBe(200);
    expect(await row(s.id)).toMatchObject({ publicationStatus: "PENDING_WITHDRAWAL", isVisible: false, hiddenForUnpaid: false, unpaidRestoreStatus: null });
  });

  it("transfert impayé vers identité : détacher l’impayé sans vérifié restant passe la main", async () => {
    const s = await setup();
    await verify(s.ownerId);
    await unpaid(s.ownerId);
    const co = await coOwner(s.id, { verified: false });
    await set(s.id, { publicationStatus: "HIDDEN", isVisible: false, hiddenForUnpaid: true, unpaidRestoreStatus: "PUBLISHED", restoreVisible: true });
    expect((await s.admin.delete(`/api/admin/establishments/${s.id}/owners/${s.ownerId}`)).status).toBe(200);
    expect(await row(s.id)).toMatchObject({ publicationStatus: "HIDDEN", hiddenForUnpaid: false, unpaidRestoreStatus: null, identityRestoreStatus: "PUBLISHED" });
    expect((await s.admin.post(`/api/admin/directory/owners/${co}/verify-identity`)).status).toBe(200);
    expect(await row(s.id)).toMatchObject({ publicationStatus: "PUBLISHED", isVisible: true });
  });

  it("transfert identité vers impayé : détacher le non-vérifié avec un impayé restant passe la main", async () => {
    const s = await setup();
    const co = await coOwner(s.id, { unpaid: true });
    await set(s.id, { publicationStatus: "HIDDEN", isVisible: false, identityRestoreStatus: "PUBLISHED", restoreVisible: true });
    expect((await s.admin.delete(`/api/admin/establishments/${s.id}/owners/${s.ownerId}`)).status).toBe(200);
    expect(await row(s.id)).toMatchObject({ publicationStatus: "HIDDEN", identityRestoreStatus: null, hiddenForUnpaid: true, unpaidRestoreStatus: "PUBLISHED" });
    expect((await s.admin.post(`/api/admin/owners/${co}/subscription/paid`).send({ year: 2028 })).status).toBe(200);
    expect(await row(s.id)).toMatchObject({ publicationStatus: "PUBLISHED", isVisible: true });
  });

  it("supprimer le propriétaire fautif rétablit aussi le logement", async () => {
    const s = await setup();
    await coOwner(s.id);
    await set(s.id, { publicationStatus: "HIDDEN", isVisible: false, identityRestoreStatus: "PUBLISHED", restoreVisible: true });
    expect((await s.admin.delete(`/api/admin/owners/${s.ownerId}`)).status).toBe(200);
    expect(await row(s.id)).toMatchObject({ publicationStatus: "PUBLISHED", isVisible: true, identityRestoreStatus: null });
  });

  it("rattacher un propriétaire vérifié rétablit l’attente identité", async () => {
    const s = await setup();
    await verify(s.b.ownerProfileId);
    await set(s.id, { publicationStatus: "HIDDEN", isVisible: false, identityRestoreStatus: "PUBLISHED", restoreVisible: true });
    const res = await s.admin.post(`/api/admin/establishments/${s.id}/owners`).send({ ownerId: s.b.ownerProfileId });
    expect(res.status).toBe(201);
    expect(await row(s.id)).toMatchObject({ publicationStatus: "PUBLISHED", isVisible: true, identityRestoreStatus: null });
  });

  it("rattacher un vérifié impayé à une attente identité transfère la cause, sans republier", async () => {
    const s = await setup();
    await verify(s.b.ownerProfileId);
    await unpaid(s.b.ownerProfileId);
    await set(s.id, { publicationStatus: "HIDDEN", isVisible: false, identityRestoreStatus: "PUBLISHED", restoreVisible: true });
    expect((await s.admin.post(`/api/admin/establishments/${s.id}/owners`).send({ ownerId: s.b.ownerProfileId })).status).toBe(201);
    expect(await row(s.id)).toMatchObject({ publicationStatus: "HIDDEN", isVisible: false, identityRestoreStatus: null, hiddenForUnpaid: true, unpaidRestoreStatus: "PUBLISHED" });
  });

  it("rattacher un impayé à un logement publié le masque toujours", async () => {
    const s = await setup();
    await verify(s.ownerId);
    await unpaid(s.b.ownerProfileId);
    expect((await s.admin.post(`/api/admin/establishments/${s.id}/owners`).send({ ownerId: s.b.ownerProfileId })).status).toBe(201);
    expect(await row(s.id)).toMatchObject({ publicationStatus: "HIDDEN", isVisible: false, hiddenForUnpaid: true, unpaidRestoreStatus: "PUBLISHED" });
  });
});

describe("correctif3-2 : courses de publication et de modération", () => {
  it("course : la demande de publication n’écrase ni le rétablissement ni le retrait en attente", async () => {
    const s = await setup();
    for (const [status, error] of [["PUBLISHED", "ALREADY_PUBLISHED"], ["PENDING_WITHDRAWAL", "WITHDRAWAL_PENDING"]] as const) {
      await set(s.id, { publicationStatus: "HIDDEN", isVisible: false, identityRestoreStatus: status, restoreVisible: true });
      // Entrelace le rétablissement entre la lecture de la demande et sa transition :
      // un verrou de ligne ne suffit pas, l’updateMany lit un instantané déjà en attente.
      const restore = interleaveUpdateMany(async () => {
        await set(s.id, { publicationStatus: status, isVisible: true, identityRestoreStatus: null, restoreVisible: null });
      });
      const res = await Promise.resolve(s.owner.post(`/api/admin/establishments/${s.id}/publication-request`)).finally(restore);
      expect(res.status).toBe(409);
      expect(res.body.error).toBe(error);
      expect(await row(s.id)).toMatchObject({ publicationStatus: status, isVisible: true });
    }
  });

  it("modération d’un archivé : un désarchivage intercalé ne republie pas", async () => {
    const s = await setup();
    await verify(s.ownerId);
    await set(s.id, { publicationStatus: "HIDDEN", isVisible: false, archivedAt: new Date(), archivedStatus: "PUBLISHED", restoreVisible: true });
    const report = await prisma.listingReport.create({ data: { establishmentId: s.id, reason: "x", ownerContactedAt: new Date() } });
    // Intercale le désarchivage entre les écritures de la modération, si elle en fait plusieurs.
    const restore = interleaveUpdateMany(async () => {
      await s.admin.post(`/api/admin/establishments/${s.id}/unarchive`);
    });
    const res = await Promise.resolve(s.admin.post(`/api/admin/listing-reports/${report.id}/hide`)).finally(restore);
    expect(res.status).toBe(200);
    if ((await row(s.id)).archivedAt) {
      expect((await s.admin.post(`/api/admin/establishments/${s.id}/unarchive`)).status).toBe(200);
    }
    expect(await row(s.id)).toMatchObject({
      publicationStatus: "HIDDEN",
      isVisible: false,
      archivedAt: null,
      archivedStatus: null,
      identityRestoreStatus: null,
      hiddenForUnpaid: false,
      unpaidRestoreStatus: null
    });
  });
});
