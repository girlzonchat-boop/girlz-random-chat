
export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/ws") {
      if (request.headers.get("Upgrade") !== "websocket") {
        return new Response("WebSocket required", { status: 426 });
      }

      const id = env.MATCHMAKER.idFromName("main-room");
      const room = env.MATCHMAKER.get(id);

      return room.fetch(request);
    }

    return env.ASSETS.fetch(request);
  }
};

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
      status: "idle",
      partnerId: null
    });

    this.send(server, { type: "connected" });
    this.broadcastOnline();

    return new Response(null, {
      status: 101,
      webSocket: client
    });
  }

  info(ws) {
    return ws.deserializeAttachment() || {};
  }

  save(ws, data) {
    ws.serializeAttachment(data);
  }

  send(ws, data) {
    try {
      if (ws.readyState === 1) {
        ws.send(JSON.stringify(data));
      }
    } catch {}
  }

  sockets() {
    return this.state.getWebSockets();
  }

  findById(id) {
    return this.sockets().find(ws => {
      return ws.readyState === 1 && this.info(ws).id === id;
    });
  }

  broadcastOnline() {
    const count = this.sockets().filter(
      ws => ws.readyState === 1
    ).length;

    for (const ws of this.sockets()) {
      this.send(ws, {
        type: "online",
        count
      });
    }
  }

  async webSocketMessage(ws, message) {
    let data;

    try {
      data = JSON.parse(message);
    } catch {
      return;
    }

    if (data.type === "join") {
      this.join(ws);
      return;
    }

    if (data.type === "message") {
      this.chatMessage(ws, data);
      return;
    }

    if (data.type === "skip") {
      this.skip(ws);
      return;
    }
  }

  join(ws) {
    const current = this.info(ws);

    if (current.status === "matched") {
      return;
    }

    if (current.status === "waiting") {
      this.send(ws, {
        type: "waiting",
        message: "جاري البحث عن بنت..."
      });
      return;
    }

    const other = this.sockets().find(candidate => {
      if (candidate === ws || candidate.readyState !== 1) {
        return false;
      }

      return this.info(candidate).status === "waiting";
    });

    if (!other) {
      this.save(ws, {
        ...current,
        status: "waiting",
        partnerId: null
      });

      this.send(ws, {
        type: "waiting",
        message: "جاري البحث عن بنت..."
      });

      return;
    }

    const otherInfo = this.info(other);

    this.save(ws, {
      ...current,
      status: "matched",
      partnerId: otherInfo.id
    });

    this.save(other, {
      ...otherInfo,
      status: "matched",
      partnerId: current.id
    });

    this.send(ws, { type: "matched" });
    this.send(other, { type: "matched" });
  }

  chatMessage(ws, data) {
    const current = this.info(ws);

    if (current.status !== "matched" || !current.partnerId) {
      return;
    }

    const partner = this.findById(current.partnerId);

    if (!partner) {
      this.unpair(ws, true);
      return;
    }

    const text = String(
      data.text || data.message || data.content || ""
    ).trim();

    if (!text || text.length > 2000) {
      return;
    }

    this.send(partner, {
      type: "message",
      text,
      message: text
    });
  }

  skip(ws) {
    this.unpair(ws, true);
    this.join(ws);
  }

  unpair(ws, notifyPartner) {
    const current = this.info(ws);

    if (current.partnerId) {
      const partner = this.findById(current.partnerId);

      if (partner) {
        const partnerInfo = this.info(partner);

        this.save(partner, {
          ...partnerInfo,
          status: "idle",
          partnerId: null
        });

        if (notifyPartner) {
          this.send(partner, {
            type: "partner_left",
            message: "انتهت المحادثة"
          });
        }
      }
    }

    this.save(ws, {
      ...current,
      status: "idle",
      partnerId: null
    });
  }

  async webSocketClose(ws) {
    this.unpair(ws, true);
    this.broadcastOnline();
  }

  async webSocketError(ws) {
    this.unpair(ws, true);
    this.broadcastOnline();
  }
}
