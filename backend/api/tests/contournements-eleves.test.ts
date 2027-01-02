import { expectedFor } from "./expectedProposal.js";
import { verifiedRequest } from "./verifiedRequest.js";
import { createServer, type Server as HttpServer } from "node:http";
import { Server } from "socket.io";
import { io as ioc, type Socket } from "socket.io-client";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { createCompositionRoot } from "../src/compositionRoot.js";
import { prisma } from "../src/infra/db.js";
import { signAuthToken } from "../src/middleware/auth.js";
import {
  createAdmin,
  createClient,
  createManagerWithLodgings,
  createOwnerA,
  type TestUser
} from "./factories.js";
import { httpClient, loginCookieClient } from "./http.js";
import { getTestMailOutbox } from "./testMail.js";

const clients: Socket[] = [];
let live: { url: string; io: Server; close: () => Promise<void> } | undefined;

afterEach(async () => {
  for (const socket of clients) socket.close();
  clients.length = 0;
  if (live) {
    await live.close();
    live = undefined;
  }
});

async function confirmedBooking() {
  const owner = await createOwnerA();
  await prisma.dayConfig.createMany({
    data: ["2027-09-01", "2027-09-02", "2027-09-03", "2027-09-04", "2027-09-05"].map((day) => ({
      establishmentId: owner.lodging.id,
      date: new Date(`${day}T00:00:00.000Z`),
      priceCents: 8000
    }))
  });
  const asked = await verifiedRequest({
    startDate: "2027-09-01",
    endDate: "2027-09-04",
    name: "Locataire Secret",
    email: "locataire-secret@test.local",
    phone: "0612345678"
  });
  expect(asked.status).toBe(200);
  const ownerAgent = await loginCookieClient(owner.owner);
  await ownerAgent.post(`/api/admin/establishments/${owner.lodging.id}/activate`);
  const confirmed = await ownerAgent
    .post(`/api/admin/bookings/${asked.body.bookingId}/status`)
    .send({ status: "CONFIRMED" });
  expect(confirmed.status).toBe(200);
  return { owner, ownerAgent, bookingId: asked.body.bookingId as string, conversationId: asked.body.conversationId as string };
}

function extensionTokenFromMail(): string {
  const notice = [...getTestMailOutbox()].reverse().find((mail) => mail.text.includes("decision-prolongation"));
  expect(notice, "e-mail de décision de prolongation").toBeTruthy();
  const match = /token=([A-Za-z0-9._-]+)/.exec(notice!.text);
  expect(match).toBeTruthy();
  return decodeURIComponent(match![1]!);
}

describe("contournements élevés — routes alternatives", () => {
  it("R9/T5 : une prolongation proposée sans acceptation du locataire ne change ni dates ni prix, le refus laisse l’original, l’acceptation fige", async () => {
    const { ownerAgent, bookingId } = await confirmedBooking();
    const before = await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } });
    expect(before.agreedPriceCents).toBe(24000);

    const proposed = await ownerAgent.patch(`/api/admin/bookings/${bookingId}`).send({
      startDate: "2027-09-01",
      endDate: "2027-09-06",
      extensionPriceCents: 10000
    });
    expect(proposed.status).toBe(200);
    const pending = await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } });
    expect(pending.endDate.toISOString().slice(0, 10)).toBe("2027-09-04");
    expect(pending.agreedPriceCents).toBe(24000);

    const refused = await httpClient()
      .post(`/api/public/bookings/${bookingId}/extension-decision`)
      .send({ token: extensionTokenFromMail(), accept: false, expected: await expectedFor(bookingId, "extension") });
    expect(refused.status).toBe(200);
    const afterRefusal = await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } });
    expect(afterRefusal.endDate.toISOString().slice(0, 10)).toBe("2027-09-04");
    expect(afterRefusal.agreedPriceCents).toBe(24000);

    // 0 € seulement si le locataire l’accepte explicitement
    const reproposed = await ownerAgent.patch(`/api/admin/bookings/${bookingId}`).send({
      startDate: "2027-09-01",
      endDate: "2027-09-06",
      extensionPriceCents: 0
    });
    expect(reproposed.status).toBe(200);
    const stillPending = await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } });
    expect(stillPending.endDate.toISOString().slice(0, 10)).toBe("2027-09-04");

    const accepted = await httpClient()
      .post(`/api/public/bookings/${bookingId}/extension-decision`)
      .send({ token: extensionTokenFromMail(), accept: true, expected: await expectedFor(bookingId, "extension") });
    expect(accepted.status).toBe(200);
    const afterAccept = await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } });
    expect(afterAccept.endDate.toISOString().slice(0, 10)).toBe("2027-09-06");
    expect(afterAccept.agreedPriceCents).toBe(24000);
  });

  it("D2/M1 : le gestionnaire ne reçoit aucune donnée personnelle par le chat, le socket ni les réponses d’envoi", async () => {
    const { owner, bookingId, conversationId } = await confirmedBooking();
    await prisma.user.updateMany({
      where: { email: "locataire-secret@test.local" },
      data: { residenceAddress: "9 rue du Secret, 34000 Montpellier" }
    });
    const manager = await createManagerWithLodgings({
      email: "manager-fuites@test.local",
      lodgingIds: [owner.lodging.id]
    });
    const managerAgent = await loginCookieClient(manager);
    await managerAgent.post(`/api/admin/establishments/${owner.lodging.id}/activate`);

    const secrets = ["locataire-secret@test.local", "0612345678", "Locataire Secret", "9 rue du Secret", owner.owner.email];
    const messages = await managerAgent.get(`/api/chat/messages/${conversationId}`);
    expect(messages.status).toBe(200);
    for (const secret of secrets) expect(JSON.stringify(messages.body)).not.toContain(secret);

    const conversations = await managerAgent.get("/api/chat/conversation");
    for (const secret of secrets) expect(JSON.stringify(conversations.body)).not.toContain(secret);

    const sent = await managerAgent.post(`/api/admin/bookings/${bookingId}/send-email`);
    expect(sent.status).toBe(200);
    for (const secret of secrets) expect(JSON.stringify(sent.body)).not.toContain(secret);

    // Socket réel : conversation non vide, nouveau message du locataire
    const httpServer: HttpServer = createServer();
    const io = new Server(httpServer, { cors: { origin: "http://localhost:5173", credentials: true } });
    const { routers } = createCompositionRoot(io);
    httpServer.on("request", createApp(routers));
    await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", () => resolve()));
    const address = httpServer.address();
    if (!address || typeof address === "string") throw new Error("port introuvable");
    live = {
      url: `http://127.0.0.1:${address.port}`,
      io,
      close: async () => {
        io.close();
        await new Promise<void>((resolve, reject) => httpServer.close((err) => (err ? reject(err) : resolve())));
      }
    };
    const cookie = (user: TestUser) =>
      `sdg_token=${signAuthToken({ sub: user.id, role: user.role, email: user.email, sessionVersion: 0 })}`;
    const socket = ioc(live.url, {
      transports: ["websocket"],
      extraHeaders: { Cookie: cookie(manager) },
      reconnection: false,
      timeout: 4000
    });
    clients.push(socket);
    await new Promise<void>((resolve, reject) => {
      socket.on("connect", () => resolve());
      socket.on("connect_error", reject);
    });
    socket.emit("join", `conv:${conversationId}`);
    await new Promise((resolve) => setTimeout(resolve, 120));
    const received = new Promise<string>((resolve) => {
      socket.on("chat:new_message", (payload: unknown) => resolve(JSON.stringify(payload)));
    });
    const ownerCookie = cookie(owner.owner);
    const sentMessage = await fetch(`${live.url}/api/chat/messages/${conversationId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: ownerCookie, Origin: "http://localhost:5173" },
      body: JSON.stringify({ body: "Contact locataire-secret@test.local 0612345678 Locataire Secret" })
    });
    expect(sentMessage.status).toBe(200);
    const payload = await Promise.race([
      received,
      new Promise<string>((resolve) => setTimeout(() => resolve(""), 3000))
    ]);
    expect(payload).not.toBe("");
    for (const secret of secrets) expect(payload).not.toContain(secret);
  });

  it("R2 : annuler une réservation confirmée puis la supprimer est refusé, ligne et messages restent", async () => {
    const { ownerAgent, bookingId } = await confirmedBooking();
    const cancelled = await ownerAgent.post(`/api/admin/bookings/${bookingId}/status`).send({ status: "CANCELLED" });
    expect(cancelled.status).toBe(200);
    const removed = await ownerAgent.delete(`/api/admin/bookings/${bookingId}`);
    expect(removed.status).toBe(409);
    const row = await prisma.booking.findUnique({ where: { id: bookingId } });
    expect(row).toBeTruthy();
    expect(row!.status).toBe("CANCELLED");
    expect(await prisma.message.count({ where: { bookingId } })).toBeGreaterThan(0);
  });

  it("C4 : le rattrapage purge un compte supprimé à l’ancienne mode et les fiches orphelines, sans masquer un bien en copropriété active", async () => {
    const owner = await createOwnerA();
    const coOwner = await createClient("coproprietaire-actif@test.local");
    await prisma.user.update({ where: { id: coOwner.id }, data: { role: "OWNER" } });
    const coProfile = await prisma.owner.create({
      data: { userId: coOwner.id, firstName: "Actif", lastName: "Copropriétaire", email: coOwner.email }
    });
    await prisma.establishmentOwner.create({
      data: { ownerId: coProfile.id, establishmentId: owner.lodging.id }
    });
    // Ancienne suppression : compte anonymisé, fiche propriétaire détachée mais pleine de données.
    await prisma.owner.update({
      where: { id: owner.ownerProfileId },
      data: {
        userId: null,
        firstName: "Ancien",
        lastName: "Propriétaire Secret",
        email: "ancien-proprietaire-secret@test.local",
        phone: "0698765432",
        address: "3 rue Ancienne Secrète"
      }
    });
    await prisma.user.update({
      where: { id: owner.owner.id },
      data: {
        email: `deleted-${owner.owner.id}@deleted.local`,
        profileName: null,
        deletionRequestedAt: new Date()
      }
    });
    await prisma.establishment.update({
      where: { id: owner.lodging.id },
      data: { tenantName: "Locataire Mensuel Secret", tenantEmail: "mensuel-secret@test.local" }
    });
    const orphanTenant = await prisma.monthlyTenant.create({
      data: {
        establishmentId: owner.lodging.id,
        name: "Locataire Mensuel Secret",
        firstName: "Locataire",
        lastName: "Mensuel Secret",
        email: "mensuel-secret@test.local",
        phone: "0655443322",
        birthDate: new Date("1990-01-01T00:00:00.000Z"),
        nationality: "Secrète"
      }
    });

    const admin = await createAdmin("admin-c4-rattrapage@test.local");
    const adminAgent = await loginCookieClient(admin);
    const purged = await adminAgent.post("/api/admin/compliance/purge-orphans");
    expect(purged.status).toBe(200);
    // Idempotent
    const again = await adminAgent.post("/api/admin/compliance/purge-orphans");
    expect(again.status).toBe(200);

    const secrets = [
      "ancien-proprietaire-secret@test.local",
      "0698765432",
      "Propriétaire Secret",
      "3 rue Ancienne Secrète",
      "mensuel-secret@test.local",
      "0655443322",
      "Locataire Mensuel Secret"
    ];
    const ownerRow = await prisma.owner.findUniqueOrThrow({ where: { id: owner.ownerProfileId } });
    for (const secret of secrets) expect(JSON.stringify(ownerRow)).not.toContain(secret);
    const tenantRow = await prisma.monthlyTenant.findUniqueOrThrow({ where: { id: orphanTenant.id } });
    for (const secret of secrets) expect(JSON.stringify(tenantRow)).not.toContain(secret);
    expect(tenantRow.birthDate).toBeNull();

    // Le bien reste publié : un copropriétaire actif subsiste.
    const lodging = await prisma.establishment.findUniqueOrThrow({ where: { id: owner.lodging.id } });
    expect(lodging.publicationStatus).toBe("PUBLISHED");
    expect(lodging.isVisible).toBe(true);
    const catalog = await httpClient().get("/api/public/establishments");
    for (const secret of secrets) expect(JSON.stringify(catalog.body)).not.toContain(secret);
    const directory = await adminAgent.get("/api/admin/directory");
    for (const secret of secrets) expect(JSON.stringify(directory.body)).not.toContain(secret);
  });
});
