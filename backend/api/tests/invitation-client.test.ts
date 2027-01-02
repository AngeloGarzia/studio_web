import { describe, expect, it } from "vitest";
import { prisma } from "../src/infra/db.js";
import { createAdmin, createClient, createGuest, createManagerWithLodgings, createOwnerA } from "./factories.js";
import { httpClient, loginCookieClient } from "./http.js";
import { getTestMailOutbox } from "./testMail.js";

const dates = { startDate: "2030-06-10", endDate: "2030-06-12" };
const inviteBody = (email: string) => ({
  ...dates,
  client: { firstName: "Saisi", lastName: "ParProprietaire", email, phone: "0601020304" }
});
const tokenFromMail = (email: string) => {
  const mail = [...getTestMailOutbox()].reverse().find((m) => m.to.some((t) => t.email === email));
  const match = mail?.text?.match(/invitation=([^&\s]+)&token=([^\s]+)/);
  if (!match) throw new Error(`Invitation introuvable pour ${email}: ${JSON.stringify(mail)}`);
  return { id: decodeURIComponent(match[1]!), token: decodeURIComponent(match[2]!) };
};

describe("D3 invitation client", () => {
  it("propriétaire et gestionnaire : réponses identiques compte existant, inexistant ou non-client, aucun rattachement avant acceptation", async () => {
    const w = await createOwnerA();
    const existing = await createClient("connu@test.local");
    await prisma.user.update({ where: { id: existing.id }, data: { phone: "0699999999", profileName: "Vrai Nom" } });
    const admin = await createAdmin();
    const manager = await createManagerWithLodgings({ email: "mgr-inv@test.local", lodgingIds: [w.lodging.id] });
    for (const [actorIndex, actor] of [w.owner, manager].entries()) {
      const agent = await loginCookieClient(actor);
      const responses = [];
      for (const email of [existing.email, `inconnu-${actor.role.toLowerCase()}@test.local`, admin.email]) {
        responses.push(await agent.post("/api/admin/bookings").send(inviteBody(email)));
      }
      for (const res of responses) {
        expect(res.status).toBe(201);
        expect(res.body).toMatchObject({ ok: true, booking: null, invitation: { status: "PENDING_ACCEPTANCE", ...dates } });
        expect(JSON.stringify(res.body)).not.toContain(existing.id);
        expect(JSON.stringify(res.body)).not.toContain("Vrai Nom");
        expect(JSON.stringify(res.body)).not.toContain("0699999999");
      }
      const shapes = responses.map((r) => ({ ...r.body, invitation: { ...r.body.invitation, id: "x", expiresAt: "x" } }));
      expect(shapes[1]).toEqual(shapes[0]);
      expect(shapes[2]).toEqual(shapes[0]);
      // Ni réservation, ni conversation, ni annuaire, ni profil réécrit avant acceptation.
      expect(await prisma.booking.count({ where: { establishmentId: w.lodging.id } })).toBe(0);
      expect(await prisma.conversation.count({ where: { establishmentId: w.lodging.id } })).toBe(0);
      const clients = await agent.get("/api/admin/clients");
      expect(JSON.stringify(clients.body)).not.toContain("inconnu-");
      expect((await prisma.user.findUniqueOrThrow({ where: { id: existing.id } })).profileName).toBe("Vrai Nom");
      const list = await agent.get("/api/admin/client-invitations");
      expect(list.status).toBe(200);
      expect(list.body).toHaveLength(3 * (actorIndex + 1));
      expect(JSON.stringify(list.body)).not.toContain("tokenHash");
    }
  });

  it("acceptation explicite : rattachement seulement ensuite, jeton à usage unique, profil existant intact", async () => {
    const w = await createOwnerA();
    const existing = await createClient("accepte@test.local");
    await prisma.user.update({ where: { id: existing.id }, data: { phone: "0699999999", profileName: "Vrai Nom", selfRegistered: true, isGuest: true } });
    const agent = await loginCookieClient(w.owner);
    await agent.post("/api/admin/bookings").send(inviteBody(existing.email));
    const { id, token } = tokenFromMail(existing.email);
    const details = await httpClient().post(`/api/public/client-invitations/${id}/details`).send({ token });
    expect(details.status).toBe(200);
    expect(details.body).toMatchObject({ status: "PENDING_ACCEPTANCE", ...dates, lodgingName: w.lodging.name });
    expect(JSON.stringify(details.body)).not.toContain("Vrai Nom");
    const accepted = await httpClient().post(`/api/public/client-invitations/${id}/decision`).send({ token, accept: true });
    expect(accepted.status).toBe(200);
    expect(accepted.body).toMatchObject({ ok: true, status: "ACCEPTED" });
    const booking = await prisma.booking.findFirstOrThrow({ where: { establishmentId: w.lodging.id } });
    expect(booking).toMatchObject({ userId: existing.id, status: "CONFIRMED" });
    expect(booking.everConfirmedAt).not.toBeNull();
    const user = await prisma.user.findUniqueOrThrow({ where: { id: existing.id } });
    expect(user).toMatchObject({ profileName: "Vrai Nom", phone: "0699999999", selfRegistered: true });
    const reuse = await httpClient().post(`/api/public/client-invitations/${id}/decision`).send({ token, accept: true });
    expect(reuse.status).toBe(403);
    expect(await prisma.booking.count()).toBe(1);
  });

  it("nouveau client : compte créé seulement à l’acceptation, coordonnées confirmées par le titulaire", async () => {
    const w = await createOwnerA();
    const agent = await loginCookieClient(w.owner);
    await agent.post("/api/admin/bookings").send(inviteBody("nouveau@test.local"));
    expect(await prisma.user.count({ where: { email: "nouveau@test.local" } })).toBe(0);
    const { id, token } = tokenFromMail("nouveau@test.local");
    const accepted = await httpClient().post(`/api/public/client-invitations/${id}/decision`).send({
      token, accept: true, firstName: "Confirmé", lastName: "Titulaire", phone: "0611223344"
    });
    expect(accepted.status).toBe(200);
    const user = await prisma.user.findUniqueOrThrow({ where: { email: "nouveau@test.local" } });
    expect(user).toMatchObject({ profileName: "Confirmé Titulaire", phone: "0611223344", isGuest: true });
    expect(await prisma.booking.count({ where: { userId: user.id, status: "CONFIRMED" } })).toBe(1);
  });

  it("refus et expiration : aucun rattachement, aucun compte, jeton inutilisable", async () => {
    const w = await createOwnerA();
    const agent = await loginCookieClient(w.owner);
    await agent.post("/api/admin/bookings").send(inviteBody("refuse@test.local"));
    const refused = tokenFromMail("refuse@test.local");
    expect((await httpClient().post(`/api/public/client-invitations/${refused.id}/decision`).send({ token: refused.token, accept: false })).body)
      .toMatchObject({ ok: true, status: "REFUSED" });
    expect((await httpClient().post(`/api/public/client-invitations/${refused.id}/decision`).send({ token: refused.token, accept: true })).status).toBe(403);

    await agent.post("/api/admin/bookings").send(inviteBody("expire@test.local"));
    const expired = tokenFromMail("expire@test.local");
    await prisma.clientInvitation.update({ where: { id: expired.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await httpClient().post(`/api/public/client-invitations/${expired.id}/decision`).send({ token: expired.token, accept: true })).status).toBe(410);
    expect(await prisma.booking.count()).toBe(0);
    expect(await prisma.user.count({ where: { email: { in: ["refuse@test.local", "expire@test.local"] } } })).toBe(0);
    const list = await agent.get("/api/admin/client-invitations");
    expect(list.body.map((i: { status: string }) => i.status).sort()).toEqual(["EXPIRED", "REFUSED"]);
  });

  it("dates non bloquées pendant l’attente ; si prises entre-temps, acceptation refusée sans rattachement", async () => {
    const w = await createOwnerA();
    const agent = await loginCookieClient(w.owner);
    await agent.post("/api/admin/bookings").send(inviteBody("attente@test.local"));
    const inv = tokenFromMail("attente@test.local");
    const other = await createGuest("autre-resa@test.local");
    await prisma.booking.create({ data: { establishmentId: w.lodging.id, userId: other.id, startDate: new Date(dates.startDate), endDate: new Date(dates.endDate), status: "CONFIRMED" } });
    const res = await httpClient().post(`/api/public/client-invitations/${inv.id}/decision`).send({ token: inv.token, accept: true });
    expect(res.status).toBe(409);
    expect(await prisma.user.count({ where: { email: "attente@test.local" } })).toBe(0);
    expect(await prisma.booking.count()).toBe(1);
  });

  it("plafond par boîte canonique : au-delà de 3 invitations par heure, plus aucun e-mail", async () => {
    const w = await createOwnerA();
    const agent = await loginCookieClient(w.owner);
    for (const email of ["cible@test.local", "cible+1@test.local", "cible+2@test.local", "cible+3@test.local"]) {
      expect((await agent.post("/api/admin/bookings").send(inviteBody(email))).status).toBe(201);
    }
    const mails = getTestMailOutbox().filter((m) => m.to.some((t) => t.email.startsWith("cible")));
    expect(mails).toHaveLength(3);
  });

  it("admin : création directe conservée, il voit tout", async () => {
    const w = await createOwnerA();
    const admin = await loginCookieClient(await createAdmin());
    const res = await admin.post("/api/admin/bookings").send(inviteBody("direct@test.local"));
    expect(res.status).toBe(201);
    expect(res.body.booking).toMatchObject({ status: "CONFIRMED" });
    expect(await prisma.booking.count({ where: { establishmentId: w.lodging.id, status: "CONFIRMED" } })).toBe(1);
  });
});
