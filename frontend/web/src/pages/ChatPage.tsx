import React from "react";
import { io } from "socket.io-client";
import { API_BASE, CHAT_PAGE_SIZE, api, type ChatConversation, type ChatMessage } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useLocale } from "../lib/locale";
import { isManagerRole } from "../lib/roles";

function AttentionMark({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" xmlns="http://www.w3.org/2000/svg" aria-hidden>
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M9.401 3.003c1.155-2 4.043-2 5.197 0l7.355 12.748c1.154 2-.577 4.5-2.598 4.5H4.644c-2.021 0-3.752-2.5-2.598-4.5L9.401 3.003zM12 8.25a.75.75 0 00-.75.75v3.75a.75.75 0 001.5 0V9a.75.75 0 00-.75-.75zm0 8.25a.75.75 0 100-1.5.75.75 0 000 1.5z"
      />
    </svg>
  );
}

/** Le même message arrive par socket et par la réponse API : garder la première version reçue. */
function appendMessage(prev: ChatMessage[], msg: ChatMessage): ChatMessage[] {
  return prev.some((m) => m.id === msg.id) ? prev : [...prev, msg];
}

export function ChatPage() {
  const { state } = useAuth();
  const { locale, t } = useLocale();
  const me = state.status === "authed" ? state.me : null;
  const managerView = Boolean(me && isManagerRole(me.role));
  const dateLocale = locale === "en" && !managerView ? "en-GB" : "fr-FR";
  const [convs, setConvs] = React.useState<ChatConversation[]>([]);
  const [activeConvId, setActiveConvId] = React.useState<string | null>(null);
  const [messages, setMessages] = React.useState<ChatMessage[]>([]);
  const [hasOlder, setHasOlder] = React.useState(false);
  const [loadingOlder, setLoadingOlder] = React.useState(false);
  const activeRef = React.useRef<string | null>(null);
  const [body, setBody] = React.useState("");
  const [lodgingName, setLodgingName] = React.useState<string | null>(null);
  const [socketError, setSocketError] = React.useState<string | null>(null);

  const refreshAdminConvs = React.useCallback(async () => {
    if (!me || !isManagerRole(me.role)) return;
    const c = await api.chatConversation();
    if (Array.isArray(c)) setConvs(c);
  }, [me]);

  React.useEffect(() => {
    void api
      .publicSettings()
      .then((settings) => {
        const name = settings.studioName.trim();
        setLodgingName(name || null);
      })
      .catch(() => setLodgingName(null));
  }, []);

  React.useEffect(() => {
    void (async () => {
      const c = await api.chatConversation();
      if (Array.isArray(c)) {
        setConvs(c);
        setActiveConvId((prev) => prev ?? c[0]?.id ?? null);
      } else {
        setConvs([c]);
        setActiveConvId(c.id);
      }
    })();
  }, []);

  React.useEffect(() => {
    activeRef.current = activeConvId;
    setHasOlder(false);
    if (!activeConvId) return;
    void (async () => {
      const m = await api.chatMessages(activeConvId);
      if (activeRef.current !== activeConvId) return;
      setHasOlder(m.length >= CHAT_PAGE_SIZE);
      setMessages((prev) => prev.filter((p) => p.conversationId === activeConvId).reduce(appendMessage, m));
      if (me && isManagerRole(me.role)) await refreshAdminConvs();
    })();
  }, [activeConvId, me, refreshAdminConvs]);

  React.useEffect(() => {
    if (!me) return;
    if (isManagerRole(me.role)) {
      if (convs.length === 0) return;
    } else if (!activeConvId) {
      return;
    }

    const socket = io(API_BASE || undefined, { withCredentials: true, transports: ["websocket"] });
    const rooms =
      isManagerRole(me.role)
        ? convs.map((c) => `conv:${c.id}`)
        : activeConvId
          ? [`conv:${activeConvId}`]
          : [];
    socket.on("connect", () => {
      setSocketError(null);
      for (const r of rooms) socket.emit("join", r);
    });
    socket.on("connect_error", () => {
      setSocketError(managerView ? "La messagerie en direct n’a pas pu se connecter. Rechargez la page ou reconnectez-vous." : t("chat.socket"));
    });

    socket.on("chat:new_message", (payload: { conversationId?: string; message?: ChatMessage }) => {
      if (payload?.conversationId === activeConvId && payload.message) {
        setMessages((prev) => appendMessage(prev, payload.message as ChatMessage));
      }
      if (isManagerRole(me.role)) void refreshAdminConvs();
    });
    return () => {
      socket.disconnect();
    };
  }, [activeConvId, convs, managerView, me, refreshAdminConvs, t]);

  const loadOlder = async () => {
    const first = messages.find((m) => m.conversationId === activeConvId);
    if (!activeConvId || !first) return;
    setLoadingOlder(true);
    try {
      const older = await api.chatMessages(activeConvId, first.id);
      if (activeRef.current !== activeConvId) return;
      setHasOlder(older.length >= CHAT_PAGE_SIZE);
      setMessages((prev) => prev.reduce(appendMessage, older));
    } catch {
      setSocketError(managerView ? "Les messages précédents n’ont pas pu être chargés. Veuillez réessayer." : t("chat.olderError"));
    } finally {
      setLoadingOlder(false);
    }
  };

  const send = async () => {
    if (!activeConvId || !body.trim()) return;
    const msg = await api.chatSend(activeConvId, body.trim());
    setMessages((prev) => appendMessage(prev, msg));
    setBody("");
  };

  if (state.status !== "authed") return null;

  return (
    <div className="sdg-container py-10">
      <h1 className="sdg-title">{managerView ? "Messagerie" : t("chat.title")}</h1>
      <p className="sdg-subtitle mt-2">
        {managerView
          ? "Posez vos questions, demandez des infos, ou gérez les conversations en admin. Vous pourrez ensuite échanger vos coordonnées directes."
          : t("chat.lead")}
      </p>
      {lodgingName ? (
        <p className="mt-2 text-sm font-semibold text-water-800">
          {managerView ? `Logement : ${lodgingName}` : t("chat.lodging", { name: lodgingName })}
        </p>
      ) : null}
      {socketError ? (
        <div className="mt-4 rounded-2xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">{socketError}</div>
      ) : null}

      <div className="sdg-card mt-6 p-4 md:p-5">
        <div className={`grid gap-4 ${isManagerRole(state.me.role) ? "md:grid-cols-3" : "grid-cols-1"}`}>
          {isManagerRole(state.me.role) && (
            <div className="md:col-span-1">
              <div className="text-sm font-extrabold tracking-tight text-slate-900">Conversations</div>
              <div className="mt-3 space-y-2">
                {convs.map((c) => {
                  const active = c.id === activeConvId;
                  const unread = (c.unreadForAdmin ?? 0) > 0;
                  return (
                    <button
                      key={c.id}
                      className={`flex w-full items-center gap-2 rounded-2xl border px-3 py-2 text-left text-sm font-semibold transition ${
                        active
                          ? "border-water-300 bg-water-50 text-water-900"
                          : "border-slate-200 bg-white/70 text-slate-800 hover:bg-white"
                      }`}
                      onClick={() => setActiveConvId(c.id)}
                    >
                      <span className="min-w-0 flex-1 truncate">{c.client?.profileName ?? c.client?.email ?? c.clientId}</span>
                      {unread ? (
                        <span
                          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-amber-500 text-white shadow-sm"
                          title="Nouveau message client"
                        >
                          <AttentionMark className="h-3.5 w-3.5" />
                        </span>
                      ) : null}
                    </button>
                  );
                })}
                {convs.length === 0 && <div className="text-sm text-slate-600">Aucune conversation.</div>}
              </div>
            </div>
          )}

          <div className={isManagerRole(state.me.role) ? "md:col-span-2" : ""}>
            <div className="flex items-center justify-between">
              <div className="text-sm font-extrabold tracking-tight text-slate-900">{managerView ? "Chat" : t("chat.chat")}</div>
              <div className="text-xs font-semibold text-slate-500">
                {activeConvId ? (managerView ? "Connecté" : t("chat.connected")) : managerView ? "Choisissez une conversation" : t("chat.pick")}
              </div>
            </div>

            <div className="mt-3 h-[420px] max-h-[min(420px,70vh)] min-h-[200px] overflow-auto rounded-2xl border border-slate-200 bg-white/70 p-3">
              {hasOlder ? (
                <button type="button" className="sdg-btn-soft mb-3 w-full" disabled={loadingOlder} onClick={() => void loadOlder()}>
                  {managerView ? "Afficher les messages précédents" : t("chat.older")}
                </button>
              ) : null}
              {messages.map((m) => {
                const mine = m.senderId === state.me.id;
                return (
                  <div key={m.id} className={`mb-2 flex ${mine ? "justify-end" : "justify-start"}`}>
                    <div
                      className={`max-w-[min(520px,85vw)] rounded-2xl px-3 py-2 text-sm shadow-sm ${
                        mine ? "bg-water-700 text-white" : "bg-white text-slate-900"
                      }`}
                    >
                      <div className={`text-[12px] font-semibold ${mine ? "text-white" : "text-slate-500"}`}>
                        {new Date(m.createdAt).toLocaleString(dateLocale)}
                      </div>
                      <div className="mt-1 whitespace-pre-wrap">{m.body}</div>
                    </div>
                  </div>
                );
              })}
              {messages.length === 0 && <div className="text-sm text-slate-600">{managerView ? "Aucun message." : t("chat.empty")}</div>}
            </div>

            <div className="mt-3 flex flex-col gap-2 sm:flex-row">
              <input
                className="sdg-input"
                value={body}
                onChange={(e) => setBody(e.target.value)}
                aria-label={managerView ? "Écrire un message" : t("chat.placeholder")}
                placeholder={managerView ? "Écrire un message…" : t("chat.placeholder")}
              />
              <button className="sdg-btn-primary sm:w-32" onClick={() => void send()}>
                {managerView ? "Envoyer" : t("chat.send")}
              </button>
            </div>
            {isManagerRole(state.me.role) && activeConvId ? (
              <button
                type="button"
                className="sdg-btn-soft mt-2"
                onClick={() => {
                  const conv = convs.find((item) => item.id === activeConvId);
                  const reason = window.prompt("Motif du signalement de ce locataire");
                  if (!conv?.clientId || !reason?.trim()) return;
                  void api.reportUser(conv.clientId, reason.trim()).catch(() => setSocketError("Le signalement n’a pas pu être envoyé."));
                }}
              >
                Signaler ce locataire
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
