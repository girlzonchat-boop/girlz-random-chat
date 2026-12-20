
export class ChatRoom {
  constructor(state) {
    this.state = state;
  }

  send(socket, data) {
    try {
      if (socket && socket.readyState === 1) {
        socket.send(JSON.stringify(data));
      }
    } catch {}
  }

  info(socket) {
    return socket.deserializeAttachment() || {};
  }

  saveInfo(socket, info) {
    socket.serializeAttachment(info);
  }

  find(id) {
    return this.state.getWebSockets().find(
      socket => this.info(socket).id === id
    );
  }

  broadcastOnline() {
    const count = this.state.getWebSockets().length;

    for (const socket of this.state.getWebSockets()) {
      this.send(socket, { type: "online", count });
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
      status: "waiting",
      gameId: null,
      symbol: null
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

    // -------------------------
    // CHAT: البحث عن بنت
    // -------------------------
    if (data.type === "join") {
      current.status = "waiting";
      this.saveInfo(socket, current);

      const other = this.state.getWebSockets().find(s =>
        s !== socket &&
        this.info(s).status === "waiting" &&
        !this.info(s).peer
      );

      if (other) {
        const partner = this.info(other);

        current.peer = partner.id;
        partner.peer = current.id;

        current.status = "matched";
        partner.status = "matched";

        this.saveInfo(socket, current);
        this.saveInfo(other, partner);

        this.send(socket, { type: "matched" });
        this.send(other, { type: "matched" });
      } else {
        this.send(socket, { type: "waiting" });
      }

      return;
    }

    // -------------------------
    // CHAT: إرسال رسالة
    // -------------------------
    if (data.type === "message" && current.peer) {
      const other = this.find(current.peer);

      if (other) {
        this.send(other, {
          type: "message",
          text: String(data.text || "").slice(0, 2000)
        });
      }
      return;
    }

    // -------------------------
    // CHAT: تخطي
    // -------------------------
    if (data.type === "skip") {
      const other = current.peer
        ? this.find(current.peer)
        : null;

      current.peer = null;
      current.status = "waiting";
      this.saveInfo(socket, current);

      if (other) {
        const partner = this.info(other);
        partner.peer = null;
        partner.status = "waiting";
        this.saveInfo(other, partner);

        this.send(other, { type: "skip" });
      }

      this.send(socket, { type: "skip" });
      return;
    }

    // -------------------------
    // XO: البحث عن لاعبة
    // -------------------------
    if (data.type === "game_join") {
      if (current.gameId) {
        this.send(socket, {
          type: "game_error",
          message: "أنتِ داخل لعبة بالفعل"
        });
        return;
      }

      const result = await this.state.storage.transaction(
        async tx => {
          const waiting = await tx.get("xo_waiting");

          if (waiting && waiting.id !== current.id) {
            const gameId = crypto.randomUUID();

            const game = {
              id: gameId,
              X: waiting.id,
              O: current.id,
              board: Array(9).fill(""),
              turn: "X",
              status: "playing",
              winner: null
            };

            await tx.put("xo_game_" + gameId, game);
            await tx.delete("xo_waiting");

            return { matched: true, game };
          }

          await tx.put("xo_waiting", {
            id: current.id
          });

          return { matched: false };
        }
      );

      if (result.matched) {
        const game = result.game;
        const playerX = this.find(game.X);
        const playerO = this.find(game.O);

        if (!playerX || !playerO) {
          await this.state.storage.delete("xo_game_" + game.id);
          this.send(socket, {
            type: "game_waiting",
            message: "نبحث عن لاعبة أخرى..."
          });
          return;
        }

        const infoX = this.info(playerX);
        const infoO = this.info(playerO);

        infoX.gameId = game.id;
        infoX.symbol = "X";
        infoO.gameId = game.id;
        infoO.symbol = "O";

        this.saveInfo(playerX, infoX);
        this.saveInfo(playerO, infoO);

        this.send(playerX, {
          type: "game_matched",
          symbol: "X",
          board: game.board,
          turn: game.turn
        });

        this.send(playerO, {
          type: "game_matched",
          symbol: "O",
          board: game.board,
          turn: game.turn
        });
      } else {
        this.send(socket, {
          type: "game_waiting",
          message: "طفشانة؟ انتظري بنت تتحداكِ 💗"
        });
      }

      return;
    }

    // -------------------------
    // XO: تنفيذ حركة
    // -------------------------
    if (data.type === "game_move") {
      if (!current.gameId || !current.symbol) return;

      const index = Number(data.index);

      if (!Number.isInteger(index) || index < 0 || index > 8) {
        return;
      }

      const key = "xo_game_" + current.gameId;

      const result = await this.state.storage.transaction(
        async tx => {
          const game = await tx.get(key);

          if (!game || game.status !== "playing") return null;
          if (game.turn !== current.symbol) return null;
          if (game.board[index] !== "") return null;

          game.board[index] = current.symbol;

          const lines = [
            [0,1,2], [3,4,5], [6,7,8],
            [0,3,6], [1,4,7], [2,5,8],
            [0,4,8], [2,4,6]
          ];

          const won = lines.some(line =>
            line.every(i => game.board[i] === current.symbol)
          );

          if (won) {
            game.status = "finished";
            game.winner = current.symbol;
          } else if (game.board.every(cell => cell !== "")) {
            game.status = "draw";
          } else {
            game.turn = current.symbol === "X" ? "O" : "X";
          }

          await tx.put(key, game);
          return game;
        }
      );

      if (!result) return;

      const playerX = this.find(result.X);
      const playerO = this.find(result.O);

      const update = {
        type: "game_update",
        board: result.board,
        turn: result.turn,
        status: result.status,
        winner: result.winner
      };

      this.send(playerX, update);
      this.send(playerO, update);
      return;
    }

    // -------------------------
    // XO: مغادرة اللعبة
    // -------------------------
    if (data.type === "game_leave") {
      await this.leaveGame(socket);
      return;
    }
  }

  async leaveGame(socket) {
    const current = this.info(socket);

    if (!current.gameId) {
      const waiting = await this.state.storage.get("xo_waiting");

      if (waiting && waiting.id === current.id) {
        await this.state.storage.delete("xo_waiting");
      }

      this.send(socket, { type: "game_left" });
      return;
    }

    const gameId = current.gameId;
    const key = "xo_game_" + gameId;
    const game = await this.state.storage.get(key);

    if (game) {
      const opponentId =
        game.X === current.id ? game.O : game.X;

      const opponent = this.find(opponentId);

      if (opponent) {
        const opponentInfo = this.info(opponent);
        opponentInfo.gameId = null;
        opponentInfo.symbol = null;
        this.saveInfo(opponent, opponentInfo);

        this.send(opponent, {
          type: "game_opponent_left",
          message: "غادرت منافستكِ اللعبة"
        });
      }

      await this.state.storage.delete(key);
    }

    current.gameId = null;
    current.symbol = null;
    this.saveInfo(socket, current);

    this.send(socket, { type: "game_left" });
  }

  async webSocketClose(socket) {
    const current = this.info(socket);

    await this.leaveGame(socket);

    if (current.peer) {
      const other = this.find(current.peer);

      if (other) {
        const partner = this.info(other);
        partner.peer = null;
        partner.status = "waiting";
        this.saveInfo(other, partner);

        this.send(other, {
          type: "message",
          text: "انقطع اتصال الطرف الآخر"
        });
      }
    }

    const waiting = await this.state.storage.get("xo_waiting");

    if (waiting && waiting.id === current.id) {
      await this.state.storage.delete("xo_waiting");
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
