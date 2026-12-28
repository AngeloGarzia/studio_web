import { inflateSync } from "node:zlib";
import { createServer, type Server as HttpServer } from "node:http";
import { Server } from "socket.io";
import { io as ioc, type Socket } from "socket.io-client";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { createCompositionRoot } from "../src/compositionRoot.js";
import { prisma } from "../src/infra/db.js";
import { signAuthToken } from "../src/middleware/auth.js";
import { MailService } from "../src/modules/mail/mail.service.js";
import type { QuittanceMailPayload } from "../src/modules/mail/mail.service.js";
import { hashSetupToken } from "../src/shared/password.js";
import sharp from "sharp";
import {
  createAdmin,
  createClient,
  createOwnerA,
  seedVisibleEstablishment,
  TEST_PASSWORD,
  type TestUser
} from "./factories.js";
import { httpClient, loginCookieClient, TEST_APP_ORIGIN } from "./http.js";

const PNG_A = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);
const PNG_B = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADUlEQVQImWNgYPj/HwADAgH/xCAAOgAAAABJRU5ErkJggg==",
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

function authCookie(user: TestUser, sessionVersion = 0): string {
  const token = signAuthToken({ sub: user.id, role: user.role, email: user.email, sessionVersion });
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

function waitForChat(socket: Socket, ms = 250): Promise<unknown> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    socket.once("chat:new_message", (payload) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

async function addCoOwner(lodgingId: string, email: string, signature = PNG_B) {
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
      signaturePng: signature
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

function quittanceBody(establishmentId: string, tenantId: string) {
  return {
    establishmentId,
    tenantId,
    tenantEmail: "locataire-suivi@test.local",
    bailleurName: "Bailleur",
    bailleurAddress: "1 rue Test",
    bailleurPhone: "0102030405",
    bailleurEmail: "bailleur@test.local",
    tenantName: "Locataire Suivi",
    logement: "Logement A",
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

async function seedMonthlyCoOwners() {
  const world = await createOwnerA();
  await prisma.establishment.update({
    where: { id: world.lodging.id },
    data: { rentalKind: "UNFURNISHED_MONTHLY" }
  });
  await prisma.owner.update({
    where: { id: world.ownerProfileId },
    data: { signaturePng: PNG_A }
  });
  const co = await addCoOwner(world.lodging.id, "co-preview@test.local", PNG_B);
  const tenant = await prisma.monthlyTenant.create({
    data: {
      establishmentId: world.lodging.id,
      name: "Locataire Suivi",
      firstName: "Loc",
      lastName: "Suivi",
      email: "locataire-suivi@test.local",
      leaseStart: new Date("2026-01-01T00:00:00.000Z")
    }
  });
  return { world, co, tenant };
}

function pdfContains(pdf: Buffer, needle: Buffer): boolean {
  if (pdf.includes(needle)) return true;
  const raw = pdf.toString("latin1");
  const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match: RegExpExecArray | null;
  while ((match = streamRe.exec(raw))) {
    const chunk = Buffer.from(match[1] ?? "", "latin1");
    try {
      if (inflateSync(chunk).includes(needle)) return true;
    } catch {
      if (chunk.includes(needle)) return true;
    }
  }
  return false;
}

function pngsOf(payload: QuittanceMailPayload | undefined): Buffer[] {
  return (payload?.signatures ?? [])
    .map((item) => (item.png ? Buffer.from(item.png) : null))
    .filter((item): item is Buffer => Boolean(item));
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

describe("suivi P0 — signatures dans les quittances", () => {
  it("l’aperçu d’un co-propriétaire n’embarque pas la signature de l’autre", async () => {
    const { world, co, tenant } = await seedMonthlyCoOwners();
    const ownerAgent = await loginCookieClient(world.owner);
    const coAgent = await loginCookieClient(co.user);
    const admin = await createAdmin("admin-preview-sign@test.local");
    const adminAgent = await loginCookieClient(admin);

    const rgbA = await sharp(PNG_A).removeAlpha().raw().toBuffer();
    const rgbB = await sharp(PNG_B).removeAlpha().raw().toBuffer();

    const ownPreview = await ownerAgent
      .post("/api/admin/establishments/monthly-quittance/preview")
      .buffer(true)
      .parse((res, callback) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
        res.on("end", () => callback(null, Buffer.concat(chunks)));
      })
      .send(quittanceBody(world.lodging.id, tenant.id));
    expect(ownPreview.status).toBe(200);
    const ownPdf = Buffer.from(ownPreview.body);
    expect(pdfContains(ownPdf, rgbA)).toBe(true);
    expect(pdfContains(ownPdf, rgbB)).toBe(false);

    const coPreview = await coAgent
      .post("/api/admin/establishments/monthly-quittance/preview")
      .buffer(true)
      .parse((res, callback) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
        res.on("end", () => callback(null, Buffer.concat(chunks)));
      })
      .send(quittanceBody(world.lodging.id, tenant.id));
    expect(coPreview.status).toBe(200);
    const coPdf = Buffer.from(coPreview.body);
    expect(pdfContains(coPdf, rgbB)).toBe(true);
    expect(pdfContains(coPdf, rgbA)).toBe(false);

    const adminPreview = await adminAgent
      .post("/api/admin/establishments/monthly-quittance/preview")
      .buffer(true)
      .parse((res, callback) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
        res.on("end", () => callback(null, Buffer.concat(chunks)));
      })
      .send(quittanceBody(world.lodging.id, tenant.id));
    expect(adminPreview.status).toBe(200);
    const adminPdf = Buffer.from(adminPreview.body);
    expect(pdfContains(adminPdf, rgbA)).toBe(true);
    expect(pdfContains(adminPdf, rgbB)).toBe(true);
  });

  it("l’envoi de quittance ne transmet pas la signature d’un tiers", async () => {
    const { world, co, tenant } = await seedMonthlyCoOwners();
    const captured: QuittanceMailPayload[] = [];
    vi.spyOn(MailService.prototype, "sendQuittance").mockImplementation(async (payload) => {
      captured.push(payload);
    });

    const coAgent = await loginCookieClient(co.user);
    const sent = await coAgent
      .post("/api/admin/establishments/monthly-quittance")
      .send(quittanceBody(world.lodging.id, tenant.id));
    expect(sent.status).toBe(200);
    expect(captured).toHaveLength(1);
    const coPngs = pngsOf(captured[0]);
    expect(coPngs.some((png) => png.equals(PNG_B))).toBe(true);
    expect(coPngs.some((png) => png.equals(PNG_A))).toBe(false);

    captured.length = 0;
    const admin = await createAdmin("admin-send-sign@test.local");
    await prisma.user.update({
      where: { id: admin.id },
      data: { activeEstablishmentId: world.lodging.id }
    });
    const adminAgent = await loginCookieClient(admin);
    const adminSent = await adminAgent
      .post("/api/admin/establishments/monthly-quittance")
      .send(quittanceBody(world.lodging.id, tenant.id));
    expect(adminSent.status).toBe(200);
    const adminPngs = pngsOf(captured[0]);
    expect(adminPngs.some((png) => png.equals(PNG_A))).toBe(true);
    expect(adminPngs.some((png) => png.equals(PNG_B))).toBe(true);
  });
});

describe("suivi P0 — sockets déjà connectés", () => {
  it("un propriétaire détaché ne reçoit plus les messages et ne peut plus écrire", async () => {
    const world = await createOwnerA();
    const co = await addCoOwner(world.lodging.id, "live-detach@test.local");
    const admin = await createAdmin("admin-live-detach@test.local");
    const client = await createClient("client-live-detach@test.local");
    const conversation = await prisma.conversation.create({
      data: { clientId: client.id, establishmentId: world.lodging.id }
    });

    live = await startLiveServer();
    const socket = await connectSocket(live.url, authCookie(co.user));
    await joinRoom(socket, `conv:${conversation.id}`);
    expect(await roomsOf(live.io, socket.id!)).toContain(`conv:${conversation.id}`);

    const adminAgent = request.agent(live.url);
    const login = await adminAgent
      .post("/api/auth/login")
      .set("Origin", TEST_APP_ORIGIN)
      .send({ email: admin.email, password: admin.password });
    expect(login.status).toBe(200);
    const detached = await adminAgent
      .delete(`/api/admin/establishments/${world.lodging.id}/owners/${co.ownerProfileId}`)
      .set("Origin", TEST_APP_ORIGIN);
    expect(detached.status).toBe(200);
    expect(await roomsOf(live.io, socket.id!)).not.toContain(`conv:${conversation.id}`);

    const incoming = waitForChat(socket);
    const remaining = request.agent(live.url);
    const remainingLogin = await remaining
      .post("/api/auth/login")
      .set("Origin", TEST_APP_ORIGIN)
      .send({ email: world.owner.email, password: world.owner.password });
    expect(remainingLogin.status).toBe(200);
    const posted = await remaining
      .post(`/api/chat/messages/${conversation.id}`)
      .set("Origin", TEST_APP_ORIGIN)
      .send({ body: "message après détachement" });
    expect(posted.status).toBe(200);
    expect(await incoming).toBeNull();

    const former = request.agent(live.url);
    const formerLogin = await former
      .post("/api/auth/login")
      .set("Origin", TEST_APP_ORIGIN)
      .send({ email: co.user.email, password: co.user.password });
    expect(formerLogin.status).toBe(200);
    const emit = await former
      .post(`/api/chat/messages/${conversation.id}`)
      .set("Origin", TEST_APP_ORIGIN)
      .send({ body: "tentative ex-propriétaire" });
    expect(emit.status).not.toBe(200);

    await joinRoom(socket, `conv:${conversation.id}`);
    expect(await roomsOf(live.io, socket.id!)).not.toContain(`conv:${conversation.id}`);
  });

  it("un changement de rôle invalide la session socket déjà ouverte", async () => {
    const world = await createOwnerA();
    const co = await addCoOwner(world.lodging.id, "role-change@test.local");
    const admin = await createAdmin("admin-role-change@test.local");
    const client = await createClient("client-role-change@test.local");
    const conversation = await prisma.conversation.create({
      data: { clientId: client.id, establishmentId: world.lodging.id }
    });

    live = await startLiveServer();
    const socket = await connectSocket(live.url, authCookie(co.user));
    await joinRoom(socket, `conv:${conversation.id}`);
    expect(await roomsOf(live.io, socket.id!)).toContain(`conv:${conversation.id}`);

    const adminAgent = request.agent(live.url);
    expect(
      (
        await adminAgent
          .post("/api/auth/login")
          .set("Origin", TEST_APP_ORIGIN)
          .send({ email: admin.email, password: admin.password })
      ).status
    ).toBe(200);
    const patched = await adminAgent
      .patch(`/api/admin/directory/owners/${co.ownerProfileId}`)
      .set("Origin", TEST_APP_ORIGIN)
      .send({
        firstName: "Co",
        lastName: "Owner",
        email: "role-change@test.local",
        phone: "",
        address: "",
        isCompany: false,
        companyName: "",
        userId: co.user.id,
        account: {
          email: "role-change@test.local",
          profileName: "Co Owner",
          phone: "",
          role: "CLIENT",
          password: ""
        }
      });
    expect(patched.status).toBe(200);

    const stillThere = await live.io.fetchSockets();
    expect(stillThere.some((row) => row.id === socket.id)).toBe(false);

    const incoming = waitForChat(socket);
    const remaining = request.agent(live.url);
    await remaining
      .post("/api/auth/login")
      .set("Origin", TEST_APP_ORIGIN)
      .send({ email: world.owner.email, password: world.owner.password });
    await remaining
      .post(`/api/chat/messages/${conversation.id}`)
      .set("Origin", TEST_APP_ORIGIN)
      .send({ body: "après changement de rôle" });
    expect(await incoming).toBeNull();
  });
});

describe("suivi P0 — comptes et activation", () => {
  it("le diagnostic distingue les comptes historiques sans verrouiller les comptes légitimes", async () => {
    const lodging = await seedVisibleEstablishment("Diag");
    const bcrypt = await import("bcryptjs");
    const hash = await bcrypt.hash(TEST_PASSWORD, 10);
    const tokenHash = hashSetupToken("diag-token");

    const invited = await prisma.user.create({
      data: {
        email: "invited-never@test.local",
        passwordHash: hash,
        role: "OWNER",
        sessionVersion: 0,
        passwordSetupTokenHash: tokenHash,
        passwordSetupExpires: new Date(Date.now() + 60_000)
      }
    });
    const invitedOwner = await prisma.owner.create({
      data: { userId: invited.id, firstName: "Inv", lastName: "Never", email: invited.email }
    });
    await prisma.establishmentOwner.create({
      data: { ownerId: invitedOwner.id, establishmentId: lodging.id }
    });

    const resent = await prisma.user.create({
      data: {
        email: "invited-resent@test.local",
        passwordHash: hash,
        role: "OWNER",
        sessionVersion: 1,
        passwordSetupTokenHash: hashSetupToken("resent-token"),
        passwordSetupExpires: new Date(Date.now() + 60_000)
      }
    });
    const resentOwner = await prisma.owner.create({
      data: { userId: resent.id, firstName: "Inv", lastName: "Resent", email: resent.email }
    });
    await prisma.establishmentOwner.create({
      data: { ownerId: resentOwner.id, establishmentId: lodging.id }
    });

    await prisma.user.create({
      data: {
        email: "client-reset@test.local",
        passwordHash: hash,
        role: "CLIENT",
        sessionVersion: 0,
        passwordSetupTokenHash: hashSetupToken("client-reset"),
        passwordSetupExpires: new Date(Date.now() + 60_000)
      }
    });
    await prisma.user.create({
      data: {
        email: "active-owner@test.local",
        passwordHash: hash,
        role: "OWNER",
        sessionVersion: 1
      }
    });
    await prisma.user.create({
      data: {
        email: "admin-normal@test.local",
        passwordHash: hash,
        role: "ADMIN",
        sessionVersion: 0
      }
    });

    const suspects = await prisma.$queryRaw<Array<{ email: string }>>`
      SELECT u.email
      FROM "User" AS u
      WHERE u."isGuest" = false
        AND u."mustSetPassword" = false
        AND (
          EXISTS (SELECT 1 FROM "Owner" AS o WHERE o."userId" = u.id)
          OR EXISTS (SELECT 1 FROM "MonthlyTenant" AS t WHERE t."userId" = u.id)
        )
        AND (
          u."passwordSetupTokenHash" IS NOT NULL
          OR u."sessionVersion" = 0
        )
      ORDER BY u.email
    `;
    expect(suspects.map((row) => row.email)).toEqual(["invited-never@test.local", "invited-resent@test.local"]);

    const falseLocks = await prisma.$queryRaw<Array<{ email: string }>>`
      SELECT u.email
      FROM "User" AS u
      WHERE u."mustSetPassword" = true
        AND NOT EXISTS (SELECT 1 FROM "Owner" AS o WHERE o."userId" = u.id)
        AND NOT EXISTS (SELECT 1 FROM "MonthlyTenant" AS t WHERE t."userId" = u.id)
    `;
    expect(falseLocks.map((row) => row.email)).not.toContain("client-reset@test.local");
    expect(falseLocks.map((row) => row.email)).not.toContain("admin-normal@test.local");

    const stillUsable = await httpClient().post("/api/auth/login").send({
      email: "client-reset@test.local",
      password: TEST_PASSWORD
    });
    expect(stillUsable.status).toBe(200);
  });

  it("refuse un mot de passe dans le contrat de création et de confirmation", async () => {
    await seedVisibleEstablishment();
    const admin = await createAdmin("admin-password-contract@test.local");
    const agent = await loginCookieClient(admin);
    const created = await agent.post("/api/admin/directory/owners").send({
      firstName: "Sans",
      lastName: "Secret",
      email: "no-secret@test.local",
      phone: "",
      address: "",
      isCompany: false,
      companyName: "",
      account: {
        email: "no-secret@test.local",
        profileName: "Sans Secret",
        phone: "",
        role: "OWNER",
        password: "ShouldReject1"
      }
    });
    expect(created.status).toBe(400);

    const owner = await prisma.owner.create({
      data: { firstName: "Confirm", lastName: "Refuse", email: "confirm-refuse@test.local" }
    });
    const account = await agent.post(`/api/admin/directory/owners/${owner.id}/account`).send({
      email: "confirm-refuse@test.local",
      profileName: "Confirm Refuse",
      phone: "",
      role: "OWNER",
      password: ""
    });
    expect(account.status).toBe(201);
    const resent = await agent
      .post(`/api/admin/directory/owners/${owner.id}/confirmation`)
      .send({ password: "ShouldReject1" });
    expect(resent.status).toBe(400);
  });

  it("une double activation concurrente n’accepte le lien qu’une fois", async () => {
    await seedVisibleEstablishment();
    const admin = await createAdmin("admin-race@test.local");
    const mails: Array<{ setupUrl: string | null }> = [];
    vi.spyOn(MailService.prototype, "sendAccountConfirmation").mockImplementation(async (payload) => {
      mails.push(payload);
    });
    const agent = await loginCookieClient(admin);
    const owner = await prisma.owner.create({
      data: { firstName: "Race", lastName: "Token", email: "race-token@test.local" }
    });
    const account = await agent.post(`/api/admin/directory/owners/${owner.id}/account`).send({
      email: "race-token@test.local",
      profileName: "Race Token",
      phone: "",
      role: "OWNER",
      password: ""
    });
    expect(account.status).toBe(201);
    const token = new URL(mails[0]!.setupUrl!).searchParams.get("token") ?? "";
    const [first, second] = await Promise.all([
      httpClient().post("/api/auth/setup-password").send({ token, password: SETUP_PASSWORD }),
      httpClient().post("/api/auth/setup-password").send({ token, password: "OtherPass1" })
    ]);
    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([200, 400]);
    const winner = first.status === 200 ? SETUP_PASSWORD : "OtherPass1";
    const login = await httpClient().post("/api/auth/login").send({
      email: "race-token@test.local",
      password: winner
    });
    expect(login.status).toBe(200);
  });

  it("un compte ADMIN invité est inutilisable avant activation puis utilisable après", async () => {
    await seedVisibleEstablishment();
    const admin = await createAdmin("admin-invite-admin@test.local");
    const mails: Array<{ setupUrl: string | null }> = [];
    vi.spyOn(MailService.prototype, "sendAccountConfirmation").mockImplementation(async (payload) => {
      mails.push(payload);
    });
    const agent = await loginCookieClient(admin);
    const created = await agent.post("/api/admin/directory/owners").send({
      firstName: "Nouvel",
      lastName: "Admin",
      email: "invited-admin@test.local",
      phone: "",
      address: "",
      isCompany: false,
      companyName: "",
      account: {
        email: "invited-admin@test.local",
        profileName: "Nouvel Admin",
        phone: "",
        role: "ADMIN",
        password: ""
      }
    });
    expect(created.status).toBe(201);
    const before = await httpClient().post("/api/auth/login").send({
      email: "invited-admin@test.local",
      password: SETUP_PASSWORD
    });
    expect(before.status).toBe(401);
    const token = new URL(mails[0]!.setupUrl!).searchParams.get("token") ?? "";
    const activated = await httpClient().post("/api/auth/setup-password").send({
      token,
      password: SETUP_PASSWORD
    });
    expect(activated.status).toBe(200);
    const after = await httpClient().post("/api/auth/login").send({
      email: "invited-admin@test.local",
      password: SETUP_PASSWORD
    });
    expect(after.status).toBe(200);
  });

  it("un échec d’envoi puis un renvoi invalide l’ancien lien", async () => {
    await seedVisibleEstablishment();
    const admin = await createAdmin("admin-mail-fail@test.local");
    const mails: Array<{ setupUrl: string | null }> = [];
    let failNext = true;
    vi.spyOn(MailService.prototype, "sendAccountConfirmation").mockImplementation(async (payload) => {
      mails.push(payload);
      if (failNext) {
        failNext = false;
        throw new Error("MAIL_SEND_FAILED");
      }
    });
    const agent = await loginCookieClient(admin);
    const owner = await prisma.owner.create({
      data: { firstName: "Mail", lastName: "Fail", email: "mail-fail@test.local" }
    });
    const account = await agent.post(`/api/admin/directory/owners/${owner.id}/account`).send({
      email: "mail-fail@test.local",
      profileName: "Mail Fail",
      phone: "",
      role: "OWNER",
      password: ""
    });
    expect(account.status).toBe(201);
    expect(mails).toHaveLength(1);
    const firstToken = new URL(mails[0]!.setupUrl!).searchParams.get("token") ?? "";

    const resent = await agent.post(`/api/admin/directory/owners/${owner.id}/confirmation`).send({ password: "" });
    expect(resent.status).toBe(200);
    expect(mails).toHaveLength(2);
    const secondToken = new URL(mails[1]!.setupUrl!).searchParams.get("token") ?? "";
    expect(secondToken).not.toBe(firstToken);

    const stale = await httpClient().post("/api/auth/setup-password").send({
      token: firstToken,
      password: SETUP_PASSWORD
    });
    expect(stale.status).toBe(400);
    const activated = await httpClient().post("/api/auth/setup-password").send({
      token: secondToken,
      password: SETUP_PASSWORD
    });
    expect(activated.status).toBe(200);
  });
});

describe("suivi P0 — non-régression révocation et tarifs", () => {
  it("la suppression d’une fiche propriétaire ferme HTTP et Socket.io sans membre orphelin", async () => {
    const world = await createOwnerA();
    const co = await addCoOwner(world.lodging.id, "delete-owner@test.local");
    const admin = await createAdmin("admin-delete-owner@test.local");
    const client = await createClient("client-delete-owner@test.local");
    const conversation = await prisma.conversation.create({
      data: { clientId: client.id, establishmentId: world.lodging.id }
    });
    const agent = await loginCookieClient(admin);
    const removed = await agent.delete(`/api/admin/owners/${co.ownerProfileId}`);
    expect(removed.status).toBe(200);
    expect(await prisma.owner.findUnique({ where: { id: co.ownerProfileId } })).toBeNull();
    expect(
      await prisma.establishmentMember.findUnique({
        where: { userId_establishmentId: { userId: co.user.id, establishmentId: world.lodging.id } }
      })
    ).toBeNull();

    const after = await loginCookieClient(co.user);
    expect((await after.get("/api/admin/bookings")).status).not.toBe(200);

    live = await startLiveServer();
    const socket = await connectSocket(live.url, authCookie(co.user));
    await joinRoom(socket, `conv:${conversation.id}`);
    expect(await roomsOf(live.io, socket.id!)).not.toContain(`conv:${conversation.id}`);
  });

  it("accepte 366 nuits, refuse 367 et refuse 2027-02-30", async () => {
    await seedVisibleEstablishment();
    const ok = await httpClient().post("/api/public/booking-pricing-preview").send({
      startDate: "2027-01-01",
      endDate: "2028-01-02"
    });
    expect(ok.status).toBe(200);
    expect(ok.body.nightsCount).toBe(366);

    const tooLong = await httpClient().post("/api/public/booking-pricing-preview").send({
      startDate: "2027-01-01",
      endDate: "2028-01-03"
    });
    expect(tooLong.status).toBe(400);

    const invalid = await httpClient().post("/api/public/booking-pricing-preview").send({
      startDate: "2027-02-30",
      endDate: "2027-03-02"
    });
    expect(invalid.status).toBe(400);
  });
});
