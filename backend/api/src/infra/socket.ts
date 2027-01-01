import type { Server, Socket } from "socket.io";
import { authenticateToken, readAuthCookieHeader, type AuthTokenPayload } from "../middleware/auth.js";
import { prisma } from "./db.js";
import { redactMessageForManager, redactPersonalText } from "../shared/redactPersonal.js";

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
      // D2 : le gestionnaire reçoit une variante masquée, jamais le message brut.
      void (async () => {
        const conv = await prisma.conversation.findUnique({
          where: { id: conversationId },
          include: {
            client: {
              select: { email: true, profileName: true, firstName: true, lastName: true, phone: true, residenceAddress: true }
            },
            establishment: { include: { owners: { include: { owner: true } } } }
          }
        }).catch(() => null);
        const secrets = [
          conv?.client.email,
          conv?.client.profileName,
          conv?.client.firstName && conv?.client.lastName ? `${conv.client.firstName} ${conv.client.lastName}` : null,
          conv?.client.phone,
          conv?.client.residenceAddress,
          ...(conv?.establishment.owners.flatMap((link) => [
            link.owner.email,
            `${link.owner.firstName} ${link.owner.lastName}`.trim(),
            link.owner.phone,
            link.owner.address
          ]) ?? [])
        ].filter((value): value is string => Boolean(value && value.trim().length > 2));
        const base = redactMessageForManager(
          (message && typeof message === "object" ? message : { body: String(message ?? "") }) as {
            body?: unknown;
            sender?: unknown;
          }
        );
        let body: unknown = base.body;
        if (typeof body === "string") {
          let text = redactPersonalText(body);
          for (const secret of secrets) text = text.split(secret).join("[masqué]");
          body = text;
        }
        io.to(`conv-mgr:${conversationId}`).emit("chat:new_message", {
          conversationId,
          message: { ...base, body }
        });
      })();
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
  const match = /^conv(?:-mgr)?:([^:\s]+)$/.exec(room);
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
          await socket.join(session.role === "MANAGER" ? `conv-mgr:${conversationId}` : `conv:${conversationId}`);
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
