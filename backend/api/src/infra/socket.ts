import type { Server, Socket } from "socket.io";
import { authenticateToken, readAuthCookieHeader, type AuthTokenPayload } from "../middleware/auth.js";
import { prisma } from "./db.js";

/** Abstraction temps réel — les services n’importent pas Socket.io. */
export interface ChatEmitter {
  emitNewMessage(conversationId: string, message: unknown): void;
}

/** Réévalue les sockets déjà ouverts après une révocation d’accès ou de session. */
export interface SocketAccess {
  refreshUser(userId: string): Promise<void>;
}

export const noopSocketAccess: SocketAccess = {
  async refreshUser() {
    return;
  }
};

export function createSocketChatEmitter(io: Server): ChatEmitter {
  return {
    emitNewMessage(conversationId, message) {
      io.to(`conv:${conversationId}`).emit("chat:new_message", { conversationId, message });
    }
  };
}

type AuthedSocket = Socket & { data: { auth?: AuthTokenPayload } };
type SessionSocket = {
  handshake: { headers: { cookie?: string } };
  rooms: Iterable<string>;
  leave: (room: string) => unknown;
  disconnect: (close?: boolean) => unknown;
  data: { auth?: AuthTokenPayload };
};

async function scopedEstablishmentIds(userId: string, role: AuthTokenPayload["role"]): Promise<string[]> {
  const rows = await prisma.establishment.findMany({
    where:
      role === "MANAGER"
        ? { members: { some: { userId } } }
        : {
            OR: [{ members: { some: { userId } } }, { owners: { some: { owner: { userId } } } }]
          },
    select: { id: true }
  });
  return rows.map((row) => row.id);
}

async function canJoinConversation(auth: AuthTokenPayload, conversationId: string): Promise<boolean> {
  const conversation = await prisma.conversation.findUnique({
    where: { id: conversationId },
    select: { clientId: true, establishmentId: true }
  });
  if (!conversation) return false;
  if (auth.role === "ADMIN") return true;
  if (auth.role === "CLIENT") return conversation.clientId === auth.sub;
  if (auth.role === "OWNER" || auth.role === "MANAGER") {
    const ids = await scopedEstablishmentIds(auth.sub, auth.role);
    return ids.includes(conversation.establishmentId);
  }
  return false;
}

function conversationIdFromRoom(room: unknown): string | null {
  if (typeof room !== "string") return null;
  const match = /^conv:([^:\s]+)$/.exec(room);
  return match?.[1] ?? null;
}

async function currentSession(socket: SessionSocket): Promise<AuthTokenPayload | null> {
  const token = readAuthCookieHeader(socket.handshake.headers.cookie);
  return authenticateToken(token);
}

async function leaveUnauthorizedRooms(socket: SessionSocket, auth: AuthTokenPayload): Promise<void> {
  for (const room of socket.rooms) {
    const conversationId = conversationIdFromRoom(room);
    if (!conversationId) continue;
    if (!(await canJoinConversation(auth, conversationId))) {
      await socket.leave(room);
    }
  }
}

/** Handshake JWT via cookie `sdg_token`, puis join limité à `conv:<id>`. */
export function wireSocketJoin(io: Server): SocketAccess {
  io.use((socket, next) => {
    void (async () => {
      const session = await currentSession(socket);
      if (!session) {
        next(new Error("UNAUTHENTICATED"));
        return;
      }
      (socket as AuthedSocket).data.auth = session;
      next();
    })().catch(() => next(new Error("UNAUTHENTICATED")));
  });

  io.on("connection", (socket: Socket) => {
    socket.on("join", (room: unknown) => {
      void (async () => {
        const session = await currentSession(socket);
        const conversationId = conversationIdFromRoom(room);
        if (!session || !conversationId) {
          if (!session) socket.disconnect(true);
          return;
        }
        (socket as AuthedSocket).data.auth = session;
        if (await canJoinConversation(session, conversationId)) {
          await socket.join(`conv:${conversationId}`);
        }
      })();
    });
  });

  return {
    async refreshUser(userId: string) {
      const sockets = await io.fetchSockets();
      for (const socket of sockets) {
        const auth = (socket as unknown as AuthedSocket).data.auth;
        if (!auth || auth.sub !== userId) continue;
        const session = await currentSession(socket);
        if (!session) {
          socket.disconnect(true);
          continue;
        }
        (socket as unknown as AuthedSocket).data.auth = session;
        await leaveUnauthorizedRooms(socket, session);
      }
    }
  };
}
