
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
      nickname: "مستخدمة",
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
      if (ws && ws.readyState === 1) {
        ws.send(JSON.stringify(data));
      }
    } catch {}
  }

  sockets() {
    return this.state.getWebSockets();
  }

  findById(id) {
    return this.sockets().find(ws =>
      ws.readyState === 1 && this.info(ws).id === id
    );
  }

  broadcastOnline() {
    const count = this.sockets().filter(
      ws => ws.readyState === 1
    ).length;

    for (const ws of this.sockets()) {
      this.send(ws, { type: "online", count });
    }
  }

  async webSocketMessage(ws, message) {
    let data;

    try {
      data = JSON.parse(message);
    } catch {
      return;
    }

    switch (data.type) {
      case "join": {
        const current = this.info(ws);
        const nickname = String(data.nickname || "مستخدمة")
          .trim()
          .slice(0, 24);

        this.save(ws, {
          ...current,
          nickname: nickname || "مستخدمة"
        });

        this.join(ws);
        break;
      }

      case "message":
        this.chatMessage(ws, data);
        break;

      case "typing":
        this.typing(ws, data);
        break;

      case "report":
        await this.report(ws, data);
        break;

      case "skip":
        this.skip(ws);
        break;

      case "leave":
        this.unpair(ws, true);
        this.send(ws, { type: "left" });
        break;
    }
  }

  join(ws) {
    const current = this.info(ws);

    if (current.status === "matched") return;

    if (current.status === "waiting") {
      this.send(ws, {
        type: "waiting",
        message: "جاري البحث عن بنت..."
      });
      return;
    }

    const other = this.sockets().find(candidate =>
      candidate !== ws &&
      candidate.readyState === 1 &&
      this.info(candidate).status === "waiting"
    );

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

    this.send(ws, {
      type: "matched",
      partnerNickname: otherInfo.nickname
    });

    this.send(other, {
      type: "matched",
      partnerNickname: current.nickname
    });
  }

  getPartner(ws) {
    const current = this.info(ws);

    if (current.status !== "matched" || !current.partnerId) {
      return null;
    }

    return this.findById(current.partnerId);
  }

  chatMessage(ws, data) {
    const current = this.info(ws);
    const partner = this.getPartner(ws);

    if (!partner) return;

    const text = String(
      data.text || data.message || data.content || ""
    ).trim();

    if (!text || text.length > 2000) return;

    this.send(partner, {
      type: "message",
      text,
      message: text,
      senderNickname: current.nickname
    });
  }

  typing(ws, data) {
    const current = this.info(ws);
    const partner = this.getPartner(ws);

    if (!partner) return;

    this.send(partner, {
      type: "typing",
      typing: Boolean(data.typing),
      senderNickname: current.nickname
    });
  }

  async report(ws, data) {
    const current = this.info(ws);
    const partner = this.getPartner(ws);

    if (!partner) return;

    const reason = String(data.reason || "لم يتم تحديد السبب")
      .trim()
      .slice(0, 500);

    const reportId = crypto.randomUUID();

    await this.state.storage.put("report:" + reportId, {
      id: reportId,
      reporter: current.nickname,
      reported: this.info(partner).nickname,
      reason,
      createdAt: new Date().toISOString()
    });

    this.send(ws, {
      type: "report_saved",
      message: "تم حفظ البلاغ، شكرًا لمساعدتك."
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
            message: "انتهت محادثتكم"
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
