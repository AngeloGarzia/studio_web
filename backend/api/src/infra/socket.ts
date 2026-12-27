import type { Server, Socket } from "socket.io";
import { authenticateToken, readAuthCookieHeader, type AuthTokenPayload } from "../middleware/auth.js";
import { prisma } from "./db.js";

/** Abstraction temps réel — les services n’importent pas Socket.io. */
export interface ChatEmitter {
  emitNewMessage(conversationId: string, message: unknown): void;
}

export function createSocketChatEmitter(io: Server): ChatEmitter {
  return {
    emitNewMessage(conversationId, message) {
      io.to(`conv:${conversationId}`).emit("chat:new_message", { conversationId, message });
    }
  };
}

type AuthedSocket = Socket & { data: { auth?: AuthTokenPayload } };

async function ownerEstablishmentIds(userId: string): Promise<string[]> {
  const rows = await prisma.establishment.findMany({
    where: {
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
  if (auth.role === "OWNER") {
    const ids = await ownerEstablishmentIds(auth.sub);
    return ids.includes(conversation.establishmentId);
  }
  return false;
}

function conversationIdFromRoom(room: unknown): string | null {
  if (typeof room !== "string") return null;
  const match = /^conv:([^:\s]+)$/.exec(room);
  return match?.[1] ?? null;
}

/** Handshake JWT via cookie `sdg_token`, puis join limité à `conv:<id>`. */
export function wireSocketJoin(io: Server): void {
  io.use((socket, next) => {
    void (async () => {
      const token = readAuthCookieHeader(socket.handshake.headers.cookie);
      const session = await authenticateToken(token);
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
        const auth = (socket as AuthedSocket).data.auth;
        const conversationId = conversationIdFromRoom(room);
        if (!auth || !conversationId) return;
        if (await canJoinConversation(auth, conversationId)) {
          await socket.join(`conv:${conversationId}`);
        }
      })();
    });
  });
}
