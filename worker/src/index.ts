import { DurableObject } from "cloudflare:workers";

import type { ClientMsg, ServerMsg } from "../../lib/game/protocol";
import { Room } from "../../lib/game/room";

const TICK_MS = 33;
const ROOM_NAME = "public";

/** The single 공용 방. Room holds the rules; this class only wires sockets and the clock to it. */
export class GameRoom extends DurableObject<Env> {
  private room: Room;
  private loop: ReturnType<typeof setInterval> | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.room = new Room(
      {
        send: (id, msg) => this.sendTo(this.ctx.getWebSockets(id), msg),
        broadcast: (msg) => this.sendTo(this.ctx.getWebSockets(), msg),
      },
      { now: () => Date.now(), rand: Math.random },
    );
    // After an eviction the sockets survive but memory does not: seat everyone again in a fresh round.
    for (const ws of this.ctx.getWebSockets()) {
      const id = (ws.deserializeAttachment() as { id?: string } | null)?.id;
      if (id) this.room.join(id);
    }
    this.ensureLoop();
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected WebSocket", { status: 426 });
    const { 0: client, 1: server } = new WebSocketPair();
    const id = crypto.randomUUID();
    this.ctx.acceptWebSocket(server, [id]);
    server.serializeAttachment({ id });
    this.room.join(id);
    this.ensureLoop();
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    if (typeof message !== "string" || message.length > 4096) return;
    const id = this.idOf(ws);
    if (!id) return;
    let msg: ClientMsg;
    try {
      msg = JSON.parse(message) as ClientMsg;
    } catch {
      return;
    }
    if (msg && (msg.t === "ping" || (msg.t === "state" && msg.c && Array.isArray(msg.h)))) this.room.message(id, msg);
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string) {
    this.drop(ws);
    if (code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code)) ws.close(code, reason);
    else ws.close();
  }

  async webSocketError(ws: WebSocket) {
    this.drop(ws);
  }

  private drop(ws: WebSocket) {
    const id = this.idOf(ws);
    if (id) this.room.leave(id);
    if (this.room.empty && this.loop) {
      clearInterval(this.loop);
      this.loop = null;
    }
  }

  private idOf(ws: WebSocket) {
    return (ws.deserializeAttachment() as { id?: string } | null)?.id;
  }

  /** the round clock only runs while someone is connected, so an empty room can hibernate */
  private ensureLoop() {
    if (this.loop || this.room.empty) return;
    this.loop = setInterval(() => {
      this.room.tick();
      if (this.room.empty && this.loop) {
        clearInterval(this.loop);
        this.loop = null;
      }
    }, TICK_MS);
  }

  private sendTo(sockets: WebSocket[], msg: ServerMsg) {
    const text = JSON.stringify(msg);
    for (const ws of sockets) {
      try {
        ws.send(text);
      } catch {
        // socket already closing; webSocketClose will remove it
      }
    }
  }
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/room") return env.ROOM.getByName(ROOM_NAME).fetch(request);
    if (url.pathname === "/") return new Response("로드스터-분노의질주 game server", { headers: { "content-type": "text/plain; charset=utf-8" } });
    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
