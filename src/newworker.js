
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

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response("GIRLZ CHAT is running 💗");
  }
};

export class Matchmaker {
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
      status: "idle",
      partner: null
    });

    this.send(server, {
      type: "connected"
    });

    this.broadcastOnline();

    return new Response(null, {
      status: 101,
      webSocket: client
    });
  }

  getInfo(ws) {
    return ws.deserializeAttachment() || {
      status: "idle",
      partner: null
    };
  }

  setInfo(ws, info) {
    ws.serializeAttachment(info);
  }

  send(ws, data) {
    try {
      if (ws.readyState === 1) {
        ws.send(JSON.stringify(data));
      }
    } catch (error) {
      // Connection already closed
    }
  }

  getSockets() {
    return this.state.getWebSockets();
  }

  broadcastOnline() {
    const count = this.getSockets().filter(
      ws => ws.readyState === 1
    ).length;

    for (const ws of this.getSockets()) {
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
      this.send(ws, {
        type: "error",
        message: "رسالة غير صالحة"
      });
      return;
    }

    if (data.type === "join") {
      await this.joinChat(ws);
      return;
    }

    if (data.type === "message") {
      this.sendMessage(ws, data);
      return;
    }

    if (data.type === "skip") {
      await this.skipChat(ws);
      return;
    }

    if (data.type === "game_join") {
      this.send(ws, {
        type: "game_error",
        message: "نظام اللعبة يحتاج تفعيله في نسخة السيرفر."
      });
    }
  }

  async joinChat(ws) {
    const current = this.getInfo(ws);

    if (current.status === "matched") {
      this.send(ws, {
        type: "matched"
      });
      return;
    }

    for (const other of this.getSockets()) {
      if (other === ws || other.readyState !== 1) continue;

      const info = this.getInfo(other);

      if (info.status !== "waiting") continue;

      this.setInfo(ws, {
        status: "matched",
        partner: null
      });

      this.setInfo(other, {
        status: "matched",
        partner: null
      });

      this.send(ws, {
        type: "matched"
      });

      this.send(other, {
        type: "matched"
      });

      return;
    }

    this.setInfo(ws, {
      status: "waiting",
      partner: null
    });

    this.send(ws, {
      type: "waiting",
      message: "جاري البحث عن بنت..."
    });
  }

  sendMessage(ws, data) {
    const info = this.getInfo(ws);

    if (info.status !== "matched") {
      return;
    }

    const sockets = this.getSockets();

    const partner = sockets.find(other => {
      if (other === ws || other.readyState !== 1) {
        return false;
      }

      return this.getInfo(other).status === "matched";
    });

    if (!partner) {
      this.send(ws, {
        type: "partner_left"
      });
      return;
    }

    const text = String(data.text || data.message || "").trim();

    if (!text || text.length > 2000) return;

    this.send(partner, {
      type: "message",
      text,
      message: text
    });
  }

  async skipChat(ws) {
    const info = this.getInfo(ws);

    this.setInfo(ws, {
      status: "idle",
      partner: null
    });

    for (const other of this.getSockets()) {
      if (other === ws || other.readyState !== 1) continue;

      const otherInfo = this.getInfo(other);

      if (otherInfo.status === "matched") {
        this.setInfo(other, {
          status: "idle",
          partner: null
        });

        this.send(other, {
          type: "partner_left"
        });

        break;
      }
    }

    await this.joinChat(ws);
  }

  async webSocketClose(ws) {
    await this.removeConnection(ws);
  }

  async webSocketError(ws) {
    await this.removeConnection(ws);
  }

  async removeConnection(ws) {
    const info = this.getInfo(ws);

    if (info.status === "matched") {
      for (const other of this.getSockets()) {
        if (other === ws || other.readyState !== 1) continue;

        const otherInfo = this.getInfo(other);

        if (otherInfo.status === "matched") {
          this.setInfo(other, {
            status: "idle",
            partner: null
          });

          this.send(other, {
            type: "partner_left"
          });

          break;
        }
      }
    }

    this.broadcastOnline();
  }
}
