import { createServer, type Server as HttpServer } from "node:http";
import { Server } from "socket.io";
import { io as ioc, type Socket } from "socket.io-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { createCompositionRoot } from "../src/compositionRoot.js";
import { prisma } from "../src/infra/db.js";
import { wireSocketJoin } from "../src/infra/socket.js";
import { signAuthToken } from "../src/middleware/auth.js";
import { MailService } from "../src/modules/mail/mail.service.js";
import type { MailSender, SendMailInput } from "../src/infra/mail.js";
import type { SettingsRepository } from "../src/modules/settings/settings.repository.js";
import {
  createAdmin,
  createClient,
  createOwnerA,
  seedVisibleEstablishment,
  TEST_PASSWORD,
  type TestUser
} from "./factories.js";
import { httpClient, loginCookieClient } from "./http.js";

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);
const SETUP_PASSWORD = "SetupPass1";

type LiveServer = {
  url: string;
  io: Server;
  close: () => Promise<void>;
};

let live: LiveServer | undefined;
const sockets: Socket[] = [];

async function startLiveServer(): Promise<LiveServer> {
  const httpServer: HttpServer = createServer();
  const io = new Server(httpServer, {
    cors: { origin: "http://localhost:5173", credentials: true }
  });
  wireSocketJoin(io);
  const { routers } = createCompositionRoot(io);
  httpServer.on("request", createApp(routers));
  await new Promise<void>((resolve) => {
    httpServer.listen(0, "127.0.0.1", () => resolve());
  });
  const address = httpServer.address();
  if (!address || typeof address === "string") throw new Error("port introuvable");
  return {
    url: `http://127.0.0.1:${address.port}`,
    io,
    close: async () => {
      io.close();
      await new Promise<void>((resolve, reject) => {
        httpServer.close((err) => (err ? reject(err) : resolve()));
      });
    }
  };
}

function authCookie(user: TestUser): string {
  const token = signAuthToken({ sub: user.id, role: user.role, email: user.email, sessionVersion: 0 });
  return `sdg_token=${token}`;
}

function connectSocket(url: string, cookie?: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = ioc(url, {
      transports: ["websocket"],
      extraHeaders: cookie ? { Cookie: cookie } : undefined,
      reconnection: false,
      timeout: 4000
    });
    sockets.push(socket);
    socket.on("connect", () => resolve(socket));
    socket.on("connect_error", (err) => reject(err));
  });
}

async function joinRoom(socket: Socket, room: string): Promise<void> {
  socket.emit("join", room);
  await new Promise((resolve) => setTimeout(resolve, 80));
}

async function roomsOf(server: Server, socketId: string): Promise<string[]> {
  const found = await server.fetchSockets();
  const match = found.find((row) => row.id === socketId);
  return match ? [...match.rooms] : [];
}

async function addCoOwner(lodgingId: string, email: string) {
  const bcrypt = await import("bcryptjs");
  const user = await prisma.user.create({
    data: {
      email,
      passwordHash: await bcrypt.hash(TEST_PASSWORD, 10),
      role: "OWNER",
      profileName: "Co Owner",
      activeEstablishmentId: lodgingId
    }
  });
  const owner = await prisma.owner.create({
    data: {
      userId: user.id,
      firstName: "Co",
      lastName: "Owner",
      email,
      signaturePng: TINY_PNG
    }
  });
  await prisma.establishmentOwner.create({
    data: { ownerId: owner.id, establishmentId: lodgingId }
  });
  await prisma.establishmentMember.create({
    data: { userId: user.id, establishmentId: lodgingId }
  });
  return {
    user: { id: user.id, email: user.email, password: TEST_PASSWORD, role: "OWNER" as const },
    ownerProfileId: owner.id
  };
}

function captureAccountMails(): Array<{ to: string; name: string; setupUrl: string | null }> {
  const payloads: Array<{ to: string; name: string; setupUrl: string | null }> = [];
  vi.spyOn(MailService.prototype, "sendAccountConfirmation").mockImplementation(async (payload) => {
    payloads.push(payload);
  });
  return payloads;
}

function tokenFromUrl(url: string): string {
  return new URL(url).searchParams.get("token") ?? "";
}

afterEach(async () => {
  vi.restoreAllMocks();
  for (const socket of sockets) socket.close();
  sockets.length = 0;
  if (live) {
    await live.close();
    live = undefined;
  }
});

describe("faille 1 — révocation d’un ex-propriétaire", () => {
  it("un propriétaire détaché perd l’accès manager HTTP et Socket.io", async () => {
    const world = await createOwnerA();
    const co = await addCoOwner(world.lodging.id, "ex-owner@test.local");
    const admin = await createAdmin("admin-detach@test.local");
    const client = await createClient("client-detach@test.local");
    const conversation = await prisma.conversation.create({
      data: { clientId: client.id, establishmentId: world.lodging.id }
    });

    const before = await loginCookieClient(co.user);
    expect((await before.get("/api/admin/bookings")).status).toBe(200);

    const adminAgent = await loginCookieClient(admin);
    const detached = await adminAgent.delete(
      `/api/admin/establishments/${world.lodging.id}/owners/${co.ownerProfileId}`
    );
    expect(detached.status).toBe(200);
    expect(
      await prisma.establishmentMember.findUnique({
        where: { userId_establishmentId: { userId: co.user.id, establishmentId: world.lodging.id } }
      })
    ).toBeNull();

    const after = await loginCookieClient(co.user);
    expect((await after.get("/api/admin/bookings")).status).not.toBe(200);
    expect((await after.get("/api/admin/directory")).status).not.toBe(200);
    expect((await after.get("/api/admin/calendar")).status).not.toBe(200);

    live = await startLiveServer();
    const socket = await connectSocket(live.url, authCookie(co.user));
    await joinRoom(socket, `conv:${conversation.id}`);
    expect(await roomsOf(live.io, socket.id!)).not.toContain(`conv:${conversation.id}`);

    const remaining = await loginCookieClient(world.owner);
    expect((await remaining.get("/api/admin/bookings")).status).toBe(200);
  });

  it("délier le compte d’une fiche retire aussi l’appartenance", async () => {
    const world = await createOwnerA();
    const co = await addCoOwner(world.lodging.id, "unlink-owner@test.local");
    const admin = await createAdmin("admin-unlink@test.local");
    const agent = await loginCookieClient(admin);

    const updated = await agent.patch(`/api/admin/directory/owners/${co.ownerProfileId}`).send({
      firstName: "Co",
      lastName: "Owner",
      email: "unlink-owner@test.local",
      phone: "",
      address: "",
      isCompany: false,
      companyName: "",
      userId: "",
      account: null
    });
    expect(updated.status).toBe(200);
    expect(
      await prisma.establishmentMember.findUnique({
        where: { userId_establishmentId: { userId: co.user.id, establishmentId: world.lodging.id } }
      })
    ).toBeNull();

    const after = await loginCookieClient(co.user);
    expect((await after.get("/api/admin/bookings")).status).not.toBe(200);
  });
});

describe("faille 2 — lecture des signatures", () => {
  it("seul le propriétaire concerné ou un ADMIN lit la signature", async () => {
    const world = await createOwnerA();
    await prisma.owner.update({
      where: { id: world.ownerProfileId },
      data: { signaturePng: TINY_PNG }
    });
    const co = await addCoOwner(world.lodging.id, "co-sign@test.local");
    const admin = await createAdmin("admin-sign@test.local");

    const self = await loginCookieClient(world.owner);
    expect((await self.get(`/api/admin/directory/owners/${world.ownerProfileId}/signature`)).status).toBe(200);

    const other = await loginCookieClient(co.user);
    expect((await other.get(`/api/admin/directory/owners/${world.ownerProfileId}/signature`)).status).toBe(403);

    const adminAgent = await loginCookieClient(admin);
    expect((await adminAgent.get(`/api/admin/directory/owners/${world.ownerProfileId}/signature`)).status).toBe(200);

    const detached = await adminAgent.delete(
      `/api/admin/establishments/${world.lodging.id}/owners/${co.ownerProfileId}`
    );
    expect(detached.status).toBe(200);
    const former = await loginCookieClient(co.user);
    expect((await former.get(`/api/admin/directory/owners/${world.ownerProfileId}/signature`)).status).not.toBe(200);
  });
});

describe("faille 3 — activation sans mot de passe temporaire", () => {
  it("l’e-mail d’activation ne contient aucun mot de passe et le compte ne se connecte pas avant activation", async () => {
    await seedVisibleEstablishment();
    const admin = await createAdmin("admin-invite@test.local");
    const mails = captureAccountMails();
    const agent = await loginCookieClient(admin);

    const created = await agent.post("/api/admin/directory/owners").send({
      firstName: "Invité",
      lastName: "Compte",
      email: "invite-owner@test.local",
      phone: "",
      address: "",
      isCompany: false,
      companyName: "",
      account: {
        email: "invite-owner@test.local",
        profileName: "Invité Compte",
        phone: "",
        role: "OWNER",
        password: "ShouldNotMail1"
      }
    });
    expect(created.status).toBe(201);
    expect(mails).toHaveLength(1);
    expect(mails[0]?.setupUrl).toBeTruthy();
    expect(JSON.stringify(mails[0])).not.toContain("ShouldNotMail1");
    expect(JSON.stringify(mails[0])).not.toMatch(/password/i);

    const row = await prisma.user.findUniqueOrThrow({ where: { email: "invite-owner@test.local" } });
    expect(row.mustSetPassword).toBe(true);
    expect(row.passwordSetupTokenHash).toBeTruthy();

    const loginBefore = await httpClient().post("/api/auth/login").send({
      email: "invite-owner@test.local",
      password: "ShouldNotMail1"
    });
    expect(loginBefore.status).toBe(401);

    const token = tokenFromUrl(mails[0]!.setupUrl!);
    const activated = await httpClient().post("/api/auth/setup-password").send({
      token,
      password: SETUP_PASSWORD
    });
    expect(activated.status).toBe(200);

    const reused = await httpClient().post("/api/auth/setup-password").send({
      token,
      password: SETUP_PASSWORD
    });
    expect(reused.status).toBe(400);
    expect(reused.body).toEqual({ error: "TOKEN_INVALID" });

    const loginAfter = await httpClient().post("/api/auth/login").send({
      email: "invite-owner@test.local",
      password: SETUP_PASSWORD
    });
    expect(loginAfter.status).toBe(200);
  });

  it("un lien expiré ou remplacé est refusé", async () => {
    await seedVisibleEstablishment();
    const admin = await createAdmin("admin-expire@test.local");
    const mails = captureAccountMails();
    const agent = await loginCookieClient(admin);

    const owner = await prisma.owner.create({
      data: { firstName: "Lien", lastName: "Expire", email: "expire-owner@test.local" }
    });
    const account = await agent.post(`/api/admin/directory/owners/${owner.id}/account`).send({
      email: "expire-owner@test.local",
      profileName: "Lien Expire",
      phone: "",
      role: "OWNER",
      password: ""
    });
    expect(account.status).toBe(201);
    expect(mails).toHaveLength(1);
    const firstToken = tokenFromUrl(mails[0]!.setupUrl!);

    const resent = await agent.post(`/api/admin/directory/owners/${owner.id}/confirmation`).send({ password: "" });
    expect(resent.status).toBe(200);
    expect(mails).toHaveLength(2);
    const secondToken = tokenFromUrl(mails[1]!.setupUrl!);
    expect(secondToken).not.toBe(firstToken);

    const stale = await httpClient().post("/api/auth/setup-password").send({
      token: firstToken,
      password: SETUP_PASSWORD
    });
    expect(stale.status).toBe(400);

    await prisma.user.update({
      where: { email: "expire-owner@test.local" },
      data: { passwordSetupExpires: new Date(Date.now() - 60_000) }
    });
    const expired = await httpClient().post("/api/auth/setup-password").send({
      token: secondToken,
      password: SETUP_PASSWORD
    });
    expect(expired.status).toBe(400);
    expect(expired.body).toEqual({ error: "TOKEN_EXPIRED" });

    const login = await httpClient().post("/api/auth/login").send({
      email: "expire-owner@test.local",
      password: SETUP_PASSWORD
    });
    expect(login.status).toBe(401);
  });

  it("le corps de l’e-mail d’activation n’inclut aucun mot de passe", async () => {
    const sent: SendMailInput[] = [];
    const mail: MailSender = {
      enabled: true,
      send: async (input) => {
        sent.push(input);
      }
    };
    const settings = {
      findFirst: async () => null,
      create: async () => {
        throw new Error("unused");
      },
      update: async () => {
        throw new Error("unused");
      }
    } as unknown as SettingsRepository;
    const service = new MailService(mail, settings);
    await service.sendAccountConfirmation({
      to: "invite@test.local",
      name: "Invite",
      setupUrl: "http://localhost:5173/choisir-mot-de-passe?token=abc"
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.text.toLowerCase()).not.toContain("mot de passe temporaire");
    expect(sent[0]?.html.toLowerCase()).not.toContain("mot de passe temporaire");
    expect(sent[0]?.text).toContain("choisir-mot-de-passe?token=abc");
  });
});

describe("faille 4 — aperçu tarifaire public", () => {
  it("accepte une plage normale, y compris les dates ISO de l’accueil", async () => {
    await seedVisibleEstablishment();
    const ymd = await httpClient().post("/api/public/booking-pricing-preview").send({
      startDate: "2027-09-10",
      endDate: "2027-09-12"
    });
    expect(ymd.status).toBe(200);
    expect(ymd.body.nightsCount).toBe(2);
    expect(ymd.headers["x-ratelimit-limit"]).toBe("60");

    const iso = await httpClient().post("/api/public/booking-pricing-preview").send({
      startDate: "2027-09-10T00:00:00.000Z",
      endDate: "2027-09-12T00:00:00.000Z"
    });
    expect(iso.status).toBe(200);
    expect(iso.body.nightsCount).toBe(2);
  });

  it("refuse une date invalide, un ordre inversé et une plage trop longue, rapidement", async () => {
    await seedVisibleEstablishment();
    const invalid = await httpClient().post("/api/public/booking-pricing-preview").send({
      startDate: "2027",
      endDate: "2027-09-12"
    });
    expect(invalid.status).toBe(400);

    const inverted = await httpClient().post("/api/public/booking-pricing-preview").send({
      startDate: "2027-09-12",
      endDate: "2027-09-10"
    });
    expect(inverted.status).toBe(400);

    const started = Date.now();
    const tooLong = await httpClient().post("/api/public/booking-pricing-preview").send({
      startDate: "2027-01-01",
      endDate: "9999-01-01"
    });
    expect(tooLong.status).toBe(400);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("applique le rate-limit sur la route publique", async () => {
    await seedVisibleEstablishment();
    let lastStatus = 0;
    for (let i = 0; i < 61; i += 1) {
      const res = await httpClient().post("/api/public/booking-pricing-preview").send({
        startDate: "2027-09-10",
        endDate: "2027-09-12"
      });
      lastStatus = res.status;
      if (res.status === 429) break;
    }
    expect(lastStatus).toBe(429);
  });

  it("borne aussi la configuration tarifaire manager", async () => {
    await seedVisibleEstablishment();
    const admin = await createAdmin("admin-pricing@test.local");
    const agent = await loginCookieClient(admin);
    const tooLong = await agent.put("/api/admin/day-config").send({
      from: "2027-01-01",
      to: "2028-12-31",
      priceCents: 10000
    });
    expect(tooLong.status).toBe(400);

    const ok = await agent.put("/api/admin/day-config").send({
      from: "2027-01-01",
      to: "2027-01-02",
      priceCents: 10000
    });
    expect(ok.status).toBe(200);
  });
});
