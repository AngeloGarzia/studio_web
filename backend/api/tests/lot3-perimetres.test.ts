import { describe, expect, it } from "vitest";
import { prisma } from "../src/infra/db.js";
import { createAdmin, createClient, createManagerWithLodgings, createOwnerA, createOwnerB } from "./factories.js";
import { loginCookieClient } from "./http.js";

const dates = { startDate: "2030-06-10", endDate: "2030-06-12" };
const stay = (establishmentId: string, userId: string) =>
  prisma.booking.create({ data: { establishmentId, userId, startDate: new Date("2030-01-10"), endDate: new Date("2030-01-12"), status: "CONFIRMED" } });
const link = (establishmentId: string, ownerId: string) => prisma.establishmentOwner.create({ data: { establishmentId, ownerId } });
const verify = (id: string) => prisma.owner.update({ where: { id }, data: { identityVerifiedAt: new Date() } });
const hack = { firstName: "Hack", lastName: "Hack", email: "hack@evil.test", phone: "" };

async function clientWorld() {
  const a = await createOwnerA();
  const b = await createOwnerB();
  const mine = await createClient("mine@test.local");
  const other = await createClient("other@test.local");
  await prisma.user.update({ where: { id: mine.id }, data: { phone: "0600000000", residenceAddress: "1 rue A" } });
  const booking = await stay(a.lodging.id, mine.id);
  await stay(b.lodging.id, other.id);
  const manager = await createManagerWithLodgings({ email: "m@test.local", lodgingIds: [a.lodging.id] });
  return { a, b, mine, other, booking, actors: [a.owner, manager] };
}

describe("lot3.2 D2/D3 clients", () => {
  it("D3 : OWNER et MANAGER n’attachent pas un client hors périmètre, par id refusé, par e-mail invitation sans oracle", async () => {
    const w = await clientWorld();
    for (const actor of w.actors) {
      const agent = await loginCookieClient(actor);
      const byId = await agent.post("/api/admin/bookings").send({ ...dates, clientId: w.other.id });
      expect(byId.status).toBe(404);
      const byMail = await agent.post("/api/admin/bookings").send({
        ...dates, client: { firstName: "X", lastName: "Y", email: "OTHER@test.local", phone: "0601020304" }
      });
      expect(byMail.status).toBe(201);
      expect(byMail.body.invitation.status).toBe("PENDING_ACCEPTANCE");
      expect(byMail.body.booking).toBeNull();
      expect(JSON.stringify(byMail.body)).not.toContain(w.other.id);
    }
    expect(await prisma.booking.count({ where: { userId: w.other.id } })).toBe(1);
  });

  it("D3 : le profil global d’un client reste intact par toutes les routes, l’admin garde la main", async () => {
    const w = await clientWorld();
    const before = await prisma.user.findUniqueOrThrow({ where: { id: w.mine.id } });
    const patch = { firstName: "Hack", lastName: "Hack", residenceAddress: "ailleurs" };
    for (const [i, actor] of w.actors.entries()) {
      const agent = await loginCookieClient(actor);
      const upd = await agent.patch(`/api/admin/bookings/${w.booking.id}`).send({ startDate: "2030-01-10", endDate: "2030-01-12", notes: "ok", phone: "0699999999", ...patch });
      expect(upd.status).toBe(200);
      expect((await agent.post("/api/admin/bookings").send({ startDate: `2030-0${i + 3}-01`, endDate: `2030-0${i + 3}-03`, clientId: w.mine.id, ...patch })).status).toBe(201);
      expect((await agent.post("/api/admin/bookings").send({
        startDate: `2030-0${i + 6}-01`, endDate: `2030-0${i + 6}-03`, residenceAddress: "ailleurs",
        client: { firstName: "Hack", lastName: "Hack", email: w.mine.email, phone: "0601020304" }
      })).status).toBe(201);
    }
    const after = await prisma.user.findUniqueOrThrow({ where: { id: w.mine.id } });
    for (const k of ["firstName", "lastName", "profileName", "phone", "residenceAddress"] as const) expect(after[k]).toBe(before[k]);
    const admin = await loginCookieClient(await createAdmin());
    await admin.patch(`/api/admin/bookings/${w.booking.id}`).send({ startDate: "2030-01-10", endDate: "2030-01-12", ...patch });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: w.mine.id } })).firstName).toBe("Hack");
  });
});

describe("lot3.2 D3 co-propriétaires", () => {
  it("D3 : un co-propriétaire ne modifie, n’évince ni ne supprime l’autre, par aucune route", async () => {
    const a = await createOwnerA();
    const b = await createOwnerB();
    await link(a.lodging.id, b.ownerProfileId);
    const local = await prisma.owner.create({ data: { firstName: "Co", lastName: "Local", email: "co@test.local", userId: (await createClient("co@test.local")).id } });
    await link(a.lodging.id, local.id);
    const agent = await loginCookieClient(a.owner);
    for (const id of [b.ownerProfileId, local.id]) {
      const target = await prisma.owner.findUniqueOrThrow({ where: { id } });
      expect((await agent.patch(`/api/admin/owners/${id}`).send(hack)).status).toBe(403);
      expect((await agent.patch(`/api/admin/directory/owners/${id}`).send({ ...hack, userId: target.userId, account: null })).status).toBe(403);
      expect((await agent.delete(`/api/admin/establishments/${a.lodging.id}/owners/${id}`)).status).toBe(403);
      expect((await agent.delete(`/api/admin/owners/${id}`)).status).toBe(403);
      expect(await prisma.owner.findUniqueOrThrow({ where: { id } })).toEqual(target);
    }
    expect((await agent.patch(`/api/admin/owners/${a.ownerProfileId}`).send({ ...hack, email: a.owner.email })).status).toBe(200);
  });

  it("D3 : une fiche sans compte reste gérable seulement si elle n’est ni vérifiée ni partagée ailleurs", async () => {
    const a = await createOwnerA();
    const b = await createOwnerB();
    const agent = await loginCookieClient(a.owner);
    const created = await agent.post("/api/admin/owners").send({ firstName: "N", lastName: "N" });
    expect((await agent.patch(`/api/admin/owners/${created.body.id}`).send(hack)).status).toBe(200);
    await link(b.lodging.id, created.body.id);
    expect((await agent.patch(`/api/admin/owners/${created.body.id}`).send(hack)).status).toBe(403);
    const verified = await prisma.owner.create({ data: { firstName: "V", lastName: "V", identityVerifiedAt: new Date() } });
    await link(a.lodging.id, verified.id);
    expect((await agent.patch(`/api/admin/owners/${verified.id}`).send(hack)).status).toBe(403);
  });

  it("D3 : impossible de rattacher une fiche orpheline ou le compte d’un autre", async () => {
    const a = await createOwnerA();
    const b = await createOwnerB();
    const orphan = await prisma.owner.create({ data: { firstName: "O", lastName: "O", identityVerifiedAt: new Date() } });
    const second = await prisma.establishment.create({ data: { name: "A2", slug: "a2" } });
    await link(second.id, a.ownerProfileId);
    await prisma.establishmentMember.create({ data: { userId: a.owner.id, establishmentId: second.id } });
    await link(a.lodging.id, b.ownerProfileId);
    const agent = await loginCookieClient(a.owner);
    expect((await agent.post(`/api/admin/establishments/${a.lodging.id}/owners`).send({ ownerId: orphan.id })).status).toBe(404);
    expect((await agent.post(`/api/admin/establishments/${second.id}/owners`).send({ ownerId: b.ownerProfileId })).status).toBe(403);
  });

  it("D3 : annuaire et liste des propriétaires masquent les autres biens d’un co-propriétaire", async () => {
    const a = await createOwnerA();
    const b = await createOwnerB();
    await prisma.establishment.update({ where: { id: b.lodging.id }, data: { name: "BienSecret" } });
    await link(a.lodging.id, b.ownerProfileId);
    const manager = await createManagerWithLodgings({ email: "m@test.local", lodgingIds: [a.lodging.id] });
    for (const actor of [a.owner, manager]) {
      const agent = await loginCookieClient(actor);
      for (const url of ["/api/admin/directory", "/api/admin/owners", "/api/admin/establishments"]) {
        const res = await agent.get(url);
        expect(res.status).toBe(200);
        const raw = JSON.stringify(res.body);
        expect(raw).not.toContain("BienSecret");
        expect(raw).not.toContain(b.lodging.id);
      }
    }
    const admin = await loginCookieClient(await createAdmin());
    expect(JSON.stringify((await admin.get("/api/admin/directory")).body)).toContain("BienSecret");
  });
});

describe("lot3.3 P1", () => {
  it("P1 : détacher ou supprimer le dernier propriétaire vérifié d’un bien publié est refusé", async () => {
    const a = await createOwnerA();
    await verify(a.ownerProfileId);
    const agent = await loginCookieClient(a.owner);
    const co = await agent.post("/api/admin/owners").send({ firstName: "N", lastName: "N" });
    const admin = await loginCookieClient(await createAdmin());
    for (const status of ["PUBLISHED", "PENDING_WITHDRAWAL"] as const) {
      await prisma.establishment.update({ where: { id: a.lodging.id }, data: { publicationStatus: status } });
      for (const who of [agent, admin]) {
        const d = await who.delete(`/api/admin/establishments/${a.lodging.id}/owners/${a.ownerProfileId}`);
        expect(d.body.error).toBe("LAST_VERIFIED_OWNER");
        expect((await who.delete(`/api/admin/owners/${a.ownerProfileId}`)).body.error).toBe("LAST_VERIFIED_OWNER");
      }
    }
    await verify(co.body.id);
    const both = await Promise.all([a.ownerProfileId, co.body.id].map((id) => admin.delete(`/api/admin/establishments/${a.lodging.id}/owners/${id}`)));
    expect(both.filter((r) => r.status === 200)).toHaveLength(1);
  });

  it("P1/C4 : la suppression du seul compte vérifié masque le bien", async () => {
    const a = await createOwnerA();
    const b = await createOwnerB();
    await verify(a.ownerProfileId);
    await link(a.lodging.id, b.ownerProfileId);
    const admin = await loginCookieClient(await createAdmin());
    expect((await admin.post(`/api/admin/users/${a.owner.id}/delete-data`)).status).toBe(200);
    expect((await prisma.establishment.findUniqueOrThrow({ where: { id: a.lodging.id } })).publicationStatus).toBe("HIDDEN");
  });
});
