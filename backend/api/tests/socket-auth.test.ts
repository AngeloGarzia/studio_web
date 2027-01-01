import { createServer, type Server as HttpServer } from "node:http";
import { Server } from "socket.io";
import { io as ioc, type Socket } from "socket.io-client";
import { afterEach, describe, expect, it } from "vitest";
import { signAuthToken } from "../src/middleware/auth.js";
import { createApp } from "../src/app.js";
import { createCompositionRoot } from "../src/compositionRoot.js";
import { prisma } from "../src/infra/db.js";
import {
  createAdmin,
  createClient,
  createOwnerA,
  createOwnerB,
  type TestUser
} from "./factories.js";

type LiveServer = {
  url: string;
  io: Server;
  close: () => Promise<void>;
};

let live: LiveServer | undefined;
const clients: Socket[] = [];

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
    clients.push(socket);
    socket.on("connect", () => resolve(socket));
    socket.on("connect_error", (err) => reject(err));
  });
}

async function joinRoom(socket: Socket, room: string): Promise<void> {
  socket.emit("join", room);
  await new Promise((resolve) => setTimeout(resolve, 80));
}

async function roomsOf(server: Server, socketId: string): Promise<string[]> {
  const sockets = await server.fetchSockets();
  const match = sockets.find((row) => row.id === socketId);
  return match ? [...match.rooms] : [];
}

afterEach(async () => {
  for (const socket of clients) socket.close();
  clients.length = 0;
  if (live) {
    await live.close();
    live = undefined;
  }
});

describe("Socket.io authentifié", () => {
  it("refuse un visiteur anonyme au handshake", async () => {
    live = await startLiveServer();
    await expect(connectSocket(live.url)).rejects.toThrow();
  });

  it("refuse un client sur la conversation d’un autre", async () => {
    live = await startLiveServer();
    const lodging = await prisma.establishment.create({
      data: {
        name: "Logement chat",
        slug: "logement-chat",
        isDefault: true,
        isVisible: true,
        publicationStatus: "PUBLISHED",
        settings: { create: { studioName: "Logement chat", city: "Balaruc-les-Bains", equipments: [] } }
      }
    });
    const clientA = await createClient("client-sock-a@test.local");
    const clientB = await createClient("client-sock-b@test.local");
    const convA = await prisma.conversation.create({
      data: { clientId: clientA.id, establishmentId: lodging.id }
    });
    const convB = await prisma.conversation.create({
      data: { clientId: clientB.id, establishmentId: lodging.id }
    });

    const socket = await connectSocket(live.url, authCookie(clientA));
    await joinRoom(socket, `conv:${convB.id}`);
    expect(await roomsOf(live.io, socket.id!)).not.toContain(`conv:${convB.id}`);

    await joinRoom(socket, `conv:${convA.id}`);
    expect(await roomsOf(live.io, socket.id!)).toContain(`conv:${convA.id}`);

    await joinRoom(socket, "admin");
    expect(await roomsOf(live.io, socket.id!)).not.toContain("admin");
  });

  it("refuse OWNER A sur une conversation du logement B", async () => {
    live = await startLiveServer();
    const ownerA = await createOwnerA();
    const ownerB = await createOwnerB();
    const clientB = await createClient("client-sock-owner-b@test.local");
    const convB = await prisma.conversation.create({
      data: { clientId: clientB.id, establishmentId: ownerB.lodging.id }
    });
    const clientA = await createClient("client-sock-owner-a@test.local");
    const convA = await prisma.conversation.create({
      data: { clientId: clientA.id, establishmentId: ownerA.lodging.id }
    });

    const socket = await connectSocket(live.url, authCookie(ownerA.owner));
    await joinRoom(socket, `conv:${convB.id}`);
    expect(await roomsOf(live.io, socket.id!)).not.toContain(`conv:${convB.id}`);

    await joinRoom(socket, `conv:${convA.id}`);
    expect(await roomsOf(live.io, socket.id!)).toContain(`conv:${convA.id}`);
  });

  it("ADMIN peut rejoindre une conversation", async () => {
    live = await startLiveServer();
    const admin = await createAdmin("admin-sock@test.local");
    const lodging = await prisma.establishment.create({
      data: {
        name: "Logement admin chat",
        slug: "logement-admin-chat",
        isDefault: true,
        isVisible: true,
        publicationStatus: "PUBLISHED",
        settings: { create: { studioName: "Logement admin chat", city: "Balaruc-les-Bains", equipments: [] } }
      }
    });
    const client = await createClient("client-sock-admin@test.local");
    const conv = await prisma.conversation.create({
      data: { clientId: client.id, establishmentId: lodging.id }
    });

    const socket = await connectSocket(live.url, authCookie(admin));
    await joinRoom(socket, `conv:${conv.id}`);
    expect(await roomsOf(live.io, socket.id!)).toContain(`conv:${conv.id}`);
  });
});
