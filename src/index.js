export class ChatRoom {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  async fetch(request) {
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    this.state.acceptWebSocket(server);

    server.serializeAttachment({
      id: crypto.randomUUID(),
      nickname: "مجهول",
      status: "waiting",
      partnerId: null,
      lastPartnerId: null
    });

    server.send(JSON.stringify({
      type: "searching",
      message: "جاري البحث عن شخص..."
    }));

    this.matchWaiting();

    return new Response(null, {
      status: 101,
      webSocket: client
    });
  }

  webSocketMessage(ws, message) {
    try {
      const data = JSON.parse(message);
      const info = ws.deserializeAttachment();

      if (data.type === "join") {
        ws.serializeAttachment({
          ...info,
          nickname: String(data.nickname || "مجهول").slice(0, 30)
        });
        return;
      }

      if (data.type === "skip") {
        this.skip(ws);
        return;
      }

      if (data.type === "message" && info.partnerId) {
        const partner = this.findSocket(info.partnerId);

        if (partner) {
          partner.send(JSON.stringify({
            type: "message",
            nickname: info.nickname,
            text: String(data.text || "").slice(0, 2000)
          }));
        }
      }
    } catch {
      ws.send(JSON.stringify({
        type: "error",
        message: "حدث خطأ في الرسالة"
      }));
    }
  }

  findSocket(id) {
    return this.state.getWebSockets().find(ws =>
      ws.deserializeAttachment()?.id === id
    );
  }

  matchWaiting() {
    const sockets = this.state.getWebSockets();

    const waiting = sockets.filter(ws =>
      ws.deserializeAttachment()?.status === "waiting"
    );

    for (let i = 0; i < waiting.length; i++) {
      const first = waiting[i];
      const a = first.deserializeAttachment();

      if (a.status !== "waiting") continue;

      for (let j = i + 1; j < waiting.length; j++) {
        const second = waiting[j];
        const b = second.deserializeAttachment();

        if (b.status !== "waiting") continue;
        if (a.lastPartnerId === b.id) continue;
        if (b.lastPartnerId === a.id) continue;

        first.serializeAttachment({
          ...a,
          status: "chatting",
          partnerId: b.id
        });

        second.serializeAttachment({
          ...b,
          status: "chatting",
          partnerId: a.id
        });

        first.send(JSON.stringify({
          type: "matched",
          nickname: b.nickname
        }));

        second.send(JSON.stringify({
          type: "matched",
          nickname: a.nickname
        }));

        break;
      }
    }
  }

  skip(ws) {
    const info = ws.deserializeAttachment();
    const partner = info.partnerId
      ? this.findSocket(info.partnerId)
      : null;

    if (partner) {
      const p = partner.deserializeAttachment();

      partner.serializeAttachment({
        ...p,
        status: "waiting",
        partnerId: null,
        lastPartnerId: info.id
      });

      partner.send(JSON.stringify({
        type: "searching",
        message: "الشخص الآخر تخطى المحادثة"
      }));
    }

    ws.serializeAttachment({
      ...info,
      status: "waiting",
      partnerId: null,
      lastPartnerId: info.partnerId
    });

    ws.send(JSON.stringify({
      type: "searching",
      message: "جاري البحث عن شخص جديد..."
    }));

    this.matchWaiting();
  }

  webSocketClose(ws) {
    this.disconnect(ws);
  }

  webSocketError(ws) {
    this.disconnect(ws);
  }

  disconnect(ws) {
    const info = ws.deserializeAttachment();
    if (!info?.partnerId) return;

    const partner = this.findSocket(info.partnerId);

    if (partner) {
      const p = partner.deserializeAttachment();

      partner.serializeAttachment({
        ...p,
        status: "waiting",
        partnerId: null,
        lastPartnerId: info.id
      });

      partner.send(JSON.stringify({
        type: "searching",
        message: "انتهت المحادثة، جاري البحث..."
      }));

      this.matchWaiting();
    }
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/ws") {
      if (request.headers.get("Upgrade") !== "websocket") {
        return new Response("WebSocket required", {
          status: 426
        });
      }

      const id = env.MATCHMAKER.idFromName("global-chat");
      const room = env.MATCHMAKER.get(id);

      return room.fetch(request);
    }

    return new Response("Random Chat is running!");
  }
};
