
export class ChatRoom {
  constructor(state) {
    this.state = state;
  }

  send(socket, data) {
    try {
      socket.send(JSON.stringify(data));
    } catch {}
  }

  info(socket) {
    return socket.deserializeAttachment() || {};
  }

  find(id) {
    return this.state.getWebSockets().find(
      s => this.info(s).id === id
    );
  }

  broadcastOnline() {
    const sockets = this.state.getWebSockets();
    const count = sockets.length;

    for (const socket of sockets) {
      this.send(socket, {
        type: "online",
        count
      });
    }
  }

  async fetch(request) {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("WebSocket required", { status: 426 });
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    this.state.acceptWebSocket(server);

    server.serializeAttachment({
      id: crypto.randomUUID(),
      peer: null,
      status: "waiting"
    });

    this.broadcastOnline();

    return new Response(null, {
      status: 101,
      webSocket: client
    });
  }

  async webSocketMessage(socket, message) {
    let data;
    try {
      data = JSON.parse(message);
    } catch {
      return;
    }

    const current = this.info(socket);

    if (data.type === "join") {
      current.status = "waiting";
      socket.serializeAttachment(current);

      const other = this.state.getWebSockets().find(s =>
        s !== socket && this.info(s).status === "waiting"
      );

      if (other) {
        const partner = this.info(other);
        current.peer = partner.id;
        partner.peer = current.id;
        current.status = partner.status = "matched";

        socket.serializeAttachment(current);
        other.serializeAttachment(partner);

        this.send(socket, { type: "matched" });
        this.send(other, { type: "matched" });
      } else {
        this.send(socket, { type: "waiting" });
      }
      return;
    }

    if (data.type === "message" && current.peer) {
      const other = this.find(current.peer);

      if (other) {
        this.send(other, {
          type: "message",
          text: String(data.text || "").slice(0, 2000)
        });
      }
    }

    if (data.type === "skip") {
      const other = current.peer
        ? this.find(current.peer)
        : null;

      current.peer = null;
      current.status = "waiting";
      socket.serializeAttachment(current);

      if (other) {
        const partner = this.info(other);
        partner.peer = null;
        partner.status = "waiting";
        other.serializeAttachment(partner);

        this.send(other, {
          type: "message",
          text: "انقطع اتصال الطرف الآخر"
        });
      }

      this.send(socket, { type: "skip" });
    }
  }

  async webSocketClose(socket) {
    const current = this.info(socket);

    if (current.peer) {
      const other = this.find(current.peer);

      if (other) {
        const partner = this.info(other);
        partner.peer = null;
        partner.status = "waiting";
        other.serializeAttachment(partner);

        this.send(other, {
          type: "message",
          text: "انقطع اتصال الطرف الآخر"
        });
      }
    }

    this.broadcastOnline();
  }

  async webSocketError(socket) {
    await this.webSocketClose(socket);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/ws") {
      const id = env.MATCHMAKER.idFromName("global-chat");
      return env.MATCHMAKER.get(id).fetch(request);
    }

    return env.ASSETS.fetch(request);
  }
};
