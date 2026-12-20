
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
    this.game = null;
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
      partnerId: null,
      symbol: null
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
      const current = this.info(ws);
      const nickname = String(data.nickname || "مستخدمة")
        .trim()
        .slice(0, 24);

      this.save(ws, {
        ...current,
        nickname: nickname || "مستخدمة"
      });

      this.join(ws);
      return;
    }

    if (data.type === "message") {
      this.chatMessage(ws, data);
      return;
    }

    if (data.type === "typing") {
      this.typing(ws, data);
      return;
    }

    if (data.type === "xo_move") {
      this.xoMove(ws, data);
      return;
    }

    if (data.type === "xo_reset") {
      this.xoReset(ws);
      return;
    }

    if (data.type === "report") {
      await this.report(ws, data);
      return;
    }

    if (data.type === "skip") {
      this.skip(ws);
      return;
    }

    if (data.type === "leave") {
      this.unpair(ws, true);
      this.send(ws, { type: "left" });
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
        partnerId: null,
        symbol: null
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
      partnerId: otherInfo.id,
      symbol: "X"
    });

    this.save(other, {
      ...otherInfo,
      status: "matched",
      partnerId: current.id,
      symbol: "O"
    });

    this.game = {
      players: [current.id, otherInfo.id],
      board: ["", "", "", "", "", "", "", "", ""],
      turn: "X",
      winner: null,
      draw: false
    };

    this.send(ws, {
      type: "matched",
      partnerNickname: otherInfo.nickname,
      mySymbol: "X"
    });

    this.send(other, {
      type: "matched",
      partnerNickname: current.nickname,
      mySymbol: "O"
    });

    this.sendGameState();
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
      message: text,
      senderNickname: current.nickname
    });
  }

  typing(ws, data) {
    const current = this.info(ws);

    if (current.status !== "matched" || !current.partnerId) {
      return;
    }

    const partner = this.findById(current.partnerId);

    if (!partner) return;

    this.send(partner, {
      type: "typing",
      typing: Boolean(data.typing),
      senderNickname: current.nickname
    });
  }

  xoMove(ws, data) {
    const current = this.info(ws);

    if (
      current.status !== "matched" ||
      !this.game ||
      !this.game.players.includes(current.id)
    ) {
      return;
    }

    const index = Number(data.index);
    const symbol = current.symbol;

    if (
      !Number.isInteger(index) ||
      index < 0 ||
      index > 8 ||
      this.game.board[index] !== "" ||
      this.game.turn !== symbol ||
      this.game.winner ||
      this.game.draw
    ) {
      return;
    }

    this.game.board[index] = symbol;

    const lines = [
      [0, 1, 2],
      [3, 4, 5],
      [6, 7, 8],
      [0, 3, 6],
      [1, 4, 7],
      [2, 5, 8],
      [0, 4, 8],
      [2, 4, 6]
    ];

    for (const line of lines) {
      const [a, b, c] = line;

      if (
        this.game.board[a] &&
        this.game.board[a] === this.game.board[b] &&
        this.game.board[a] === this.game.board[c]
      ) {
        this.game.winner = symbol;
        break;
      }
    }

    if (!this.game.winner && this.game.board.every(Boolean)) {
      this.game.draw = true;
    }

    if (!this.game.winner && !this.game.draw) {
      this.game.turn = symbol === "X" ? "O" : "X";
    }

    this.sendGameState();
  }

  xoReset(ws) {
    const current = this.info(ws);

    if (
      current.status !== "matched" ||
      !this.game ||
      !this.game.players.includes(current.id)
    ) {
      return;
    }

    this.game.board = ["", "", "", "", "", "", "", "", ""];
    this.game.turn = "X";
    this.game.winner = null;
    this.game.draw = false;

    this.sendGameState();
  }

  sendGameState() {
    if (!this.game) return;

    for (const id of this.game.players) {
      const player = this.findById(id);

      if (player) {
        this.send(player, {
          type: "xo_update",
          board: this.game.board,
          turn: this.game.turn,
          winner: this.game.winner,
          draw: this.game.draw,
          mySymbol: this.info(player).symbol
        });
      }
    }
  }

  async report(ws, data) {
    const current = this.info(ws);

    if (current.status !== "matched" || !current.partnerId) {
      return;
    }

    const partner = this.findById(current.partnerId);

    const reason = String(data.reason || "لم يتم تحديد السبب")
      .trim()
      .slice(0, 500);

    const reportId = crypto.randomUUID();

    const record = {
      id: reportId,
      reporter: current.nickname,
      reported: partner ? this.info(partner).nickname : "غير متاحة",
      reason,
      createdAt: new Date().toISOString()
    };

    await this.state.storage.put("report:" + reportId, record);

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
          partnerId: null,
          symbol: null
        });

        if (notifyPartner) {
          this.send(partner, {
            type: "partner_left",
            message: "انتهت محادثتكم"
          });
        }
      }
    }

    this.game = null;

    this.save(ws, {
      ...current,
      status: "idle",
      partnerId: null,
      symbol: null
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
