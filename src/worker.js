export class ChatRoom {
  constructor(state, env) {
    this.state = state;
    this.env = env;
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
      name: "ضيف",
      status: "new",
      peer: null
    });

    return new Response(null, {
      status: 101,
      webSocket: client
    });
  }

  send(socket, data) {
    try {
      socket.send(JSON.stringify(data));
    } catch (error) {}
  }

  getData(socket) {
    try {
      return socket.deserializeAttachment() || {};
    } catch (error) {
      return {};
    }
  }

  findSocket(id) {
    return this.state.getWebSockets().find(socket => {
      return this.getData(socket).id === id;
    });
  }

  async webSocketMessage(socket, message) {
    let data;

    try {
      data = JSON.parse(message);
    } catch {
      return;
    }

    const current = this.getData(socket);

    if (data.type === "join") {
      current.name = String(data.name || "ضيف").slice(0, 30);
      current.status = "waiting";
      socket.serializeAttachment(current);

      const waiting = this.state.getWebSockets().find(other => {
        if (other === socket) return false;
        const info = this.getData(other);
        return info.status === "waiting" && !info.peer;
      });

      if (waiting) {
        const other = this.getData(waiting);

        current.status = "matched";
        current.peer = other.id;
        other.status = "matched";
        other.peer = current.id;

        socket.serializeAttachment(current);
        waiting.serializeAttachment(other);

        this.send(socket, { type: "matched" });
        this.send(waiting, { type: "matched" });
      } else {
        this.send(socket, { type: "waiting" });
      }

      return;
    }

    if (data.type === "message") {
      if (!current.peer) return;

      const partner = this.findSocket(current.peer);
      if (!partner) return;

      const text = String(data.text || "").slice(0, 2000);
      if (!text.trim()) return;

      this.send(partner, {
        type: "message",
        text
      });

      return;
    }

    if (data.type === "skip") {
      const partner = current.peer
        ? this.findSocket(current.peer)
        : null;

      current.peer = null;
      current.status = "searching";
      socket.serializeAttachment(current);

      if (partner) {
        const other = this.getData(partner);
        other.peer = null;
        other.status = "waiting";
        partner.serializeAttachment(other);

        this.send(partner, { type: "skip" });
      }

      this.send(socket, { type: "skip" });
    }
  }

  async webSocketClose(socket) {
    const current = this.getData(socket);

    if (current.peer) {
      const partner = this.findSocket(current.peer);

      if (partner) {
        const other = this.getData(partner);
        other.peer = null;
        other.status = "waiting";
        partner.serializeAttachment(other);

        this.send(partner, {
          type: "message",
          text: "انقطع اتصال الشخص الآخر."
        });
      }
    }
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
      const room = env.MATCHMAKER.get(id);
      return room.fetch(request);
    }

    return env.ASSETS.fetch(request);
  }
};
