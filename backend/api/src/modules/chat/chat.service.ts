import type { ChatEmitter } from "../../infra/socket.js";
import { AppError } from "../../shared/http.js";
import type { SendMessageBody } from "./chat.dto.js";
import type { ChatRepository } from "./chat.repository.js";
import { isManagerRole, type AppRole } from "../../shared/roles.js";
import type { MailService } from "../mail/mail.service.js";
import { prisma } from "../../infra/db.js";
import { parseUiLocale } from "../../shared/uiLocale.js";
import { mailCopy } from "../mail/mailCopy.js";
import { redactMessageForManager, redactPersonalText } from "../../shared/redactPersonal.js";

export class ChatService {
  constructor(
    private readonly chat: ChatRepository,
    private readonly emitter: ChatEmitter,
    private readonly mail?: MailService
  ) {}

  async getConversation(userId: string, role: AppRole) {
    if (role === "CLIENT") {
      return this.chat.findOrCreateConversation(userId);
    }
    const convs = await this.chat.listConversationsWithClient();
    const unread = await this.chat.unreadCountsByConversation();
    const unreadByConv = new Map(unread.map((r) => [r.conversationId, r.count]));
    const mapped = convs.map((c) => ({ ...c, unreadForAdmin: unreadByConv.get(c.id) ?? 0 }));
    if (role !== "MANAGER") return mapped;
    // D2 : aucune coordonnée personnelle ne parvient au gestionnaire.
    return mapped.map((conv) => ({ ...conv, client: { email: "", profileName: "" } }));
  }

  private async monthlyTenantKeys() {
    const { currentEstablishmentId } = await import("../../shared/establishmentContext.js");
    const tenants = await prisma.monthlyTenant.findMany({
      where: { establishmentId: currentEstablishmentId() },
      select: { userId: true, email: true, name: true, firstName: true, lastName: true }
    });
    return {
      ids: new Set(tenants.map((tenant) => tenant.userId).filter((id): id is string => Boolean(id))),
      emails: new Set(
        tenants.map((tenant) => tenant.email?.trim().toLowerCase()).filter((email): email is string => Boolean(email))
      ),
      names: new Set(
        tenants
          .flatMap((tenant) => [tenant.name, `${tenant.firstName} ${tenant.lastName}`.trim()])
          .map((name) => name.trim().toLowerCase())
          .filter(Boolean)
      )
    };
  }

  adminUnreadCount() {
    return this.chat.countAdminUnread().then((count) => ({ count }));
  }

  async listMessages(conversationId: string, userId: string, role: AppRole, before?: string) {
    if (role === "CLIENT") {
      const conv = await this.chat.findConversationByClient(userId);
      if (!conv || conv.id !== conversationId) throw new AppError("FORBIDDEN", 403);
    }
    if (isManagerRole(role)) {
      const conv = await this.chat.findById(conversationId);
      if (!conv) throw new AppError("NOT_FOUND", 404);
      await this.chat.markClientMessagesReadByAdmin(conversationId);
    }
    const messages = await this.chat.listMessages(conversationId, before);
    if (role !== "MANAGER") return messages;
    const conv = await prisma.conversation.findUnique({
      where: { id: conversationId },
      include: {
        client: { select: { email: true, profileName: true, firstName: true, lastName: true, phone: true, residenceAddress: true } },
        establishment: { include: { owners: { include: { owner: true } } } }
      }
    });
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
    return messages.map((message) => {
      const redacted = redactMessageForManager(message);
      let body = redactPersonalText(redacted.body);
      for (const secret of secrets) body = body.split(secret).join("[masqué]");
      return { ...redacted, body };
    });
  }

  async sendMessage(
    conversationId: string,
    userId: string,
    role: AppRole,
    body: SendMessageBody
  ) {
    if (role === "CLIENT") {
      const conv = await this.chat.findConversationByClient(userId);
      if (!conv || conv.id !== conversationId) throw new AppError("FORBIDDEN", 403);
    } else {
      const conv = await this.chat.findById(conversationId);
      if (!conv) throw new AppError("NOT_FOUND", 404);
    }
    const msg = await this.chat.createMessage({
      conversationId,
      senderId: userId,
      body: body.body
    });
    await this.chat.touchConversation(conversationId);
    this.emitter.emitNewMessage(conversationId, msg);
    if (this.mail) {
      const conv = await prisma.conversation.findUnique({
        where: { id: conversationId },
        include: {
          client: { select: { email: true, profileName: true, preferredLocale: true } },
          establishment: { include: { owners: { include: { owner: true } } } }
        }
      });
      // Un e-mail au plus par conversation, destinataire et heure glissante.
      const event = `chat:${conversationId}`;
      if (role === "CLIENT") {
        for (const link of conv?.establishment.owners ?? []) {
          const email = link.owner.email?.trim() ?? "";
          this.mail.notifyNotice({
            ...(email ? { event } : { event: `chat-noemail:${conversationId}:${link.ownerId}:${new Date().toISOString().slice(0, 10)}` }),
            to: email,
            name: `${link.owner.firstName} ${link.owner.lastName}`.trim(),
            subject: "Nouveau message d’un locataire",
            text: "Vous avez reçu un nouveau message dans la messagerie balaruc.fr.",
            dedupeMs: 3_600_000
          });
        }
      } else if (conv?.client.email) {
        const locale = parseUiLocale(conv.client.preferredLocale);
        const copy = mailCopy(locale);
        this.mail.notifyNotice({
          to: conv.client.email,
          name: conv.client.profileName,
          subject: copy.chatSubject,
          text: copy.chatText,
          locale,
          event,
          dedupeMs: 3_600_000
        });
      }
    }
    return msg;
  }
}
