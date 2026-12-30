// A live session as a Durable Object: one per session, named by its code
// (server/live/). It sleeps while nothing happens, with the windows still connected:
// what must outlast that is on the sockets themselves, or in its own storage.

import { DurableObject } from "cloudflare:workers";
import type { HistoryBucket } from "../../server/live/historyStore.js";
import { Room } from "../../server/live/room.js";
import { MAX_INCOMING_BYTES, type Conn, type ConnData, type DeckChange, type RoomStore } from "../../server/live/types.js";
import { storage } from "./storage.js";

/** How often a room makes sure its session still is one. Ending a session clears it
 *  (hourly for expired ones), so this only finds what that missed. */
const CHECK_MS = 24 * 60 * 60 * 1000;

class SocketConn implements Conn {
  readonly id: string;
  data: ConnData;
  constructor(private ws: WebSocket) {
    ({ id: this.id, data: this.data } = ws.deserializeAttachment() as { id: string; data: ConnData });
  }
  save() {
    this.ws.serializeAttachment({ id: this.id, data: this.data });
  }
  get open() {
    return this.ws.readyState === WebSocket.OPEN;
  }
  send(text: string) {
    if (this.open) this.ws.send(text);
  }
  close(code: number, reason: string) {
    this.ws.close(code, reason);
  }
  get buffered() {
    return this.ws.bufferedAmount;
  }
}

export class SessionRoom extends DurableObject {
  private conns = new Map<WebSocket, SocketConn>();
  private room: Room | null = null;

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env);
    // Answered without waking the room.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    for (const ws of ctx.getWebSockets()) this.conns.set(ws, new SocketConn(ws));
  }

  /** The room, for the session this object is named after. */
  private open(sessionId?: string): Room {
    if (this.room) return this.room;
    const { kv } = this.ctx.storage;
    const id = sessionId ?? (kv.get("session") as string);
    if (sessionId) kv.put("session", sessionId);
    const store: RoomStore = {
      put: (key, value) => kv.put(`room:${key}`, value),
      delete: (key) => void kv.delete(`room:${key}`),
      *list(prefix) {
        for (const [key, value] of kv.list({ prefix: `room:${prefix}` })) yield [key.slice("room:".length), value];
      },
      // The rest goes with it: see end().
      clear: () => {},
    };
    this.room = new Room({
      sessionId: id,
      db: storage,
      files: storage.storage.from("presentations") as unknown as HistoryBucket,
      store,
      // Without those already closing: a stalled one stays listed until it has drained.
      conns: () => new Map([...this.conns.values()].filter((c) => c.open).map((c) => [c.id, c])),
    });
    return this.room;
  }

  /** A window connects. The Worker has made sure there is such a session. */
  async fetch(request: Request): Promise<Response> {
    this.open(new URL(request.url).pathname.split("/").pop()!);
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + CHECK_MS);
    const { 0: client, 1: server } = new WebSocketPair();
    server.serializeAttachment({ id: crypto.randomUUID(), data: {} });
    this.ctx.acceptWebSocket(server);
    this.conns.set(server, new SocketConn(server));
    return new Response(null, { status: 101, webSocket: client } as ResponseInit);
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const conn = this.conns.get(ws);
    if (!conn || typeof message !== "string") return;
    if (message.length > MAX_INCOMING_BYTES) return conn.close(1009, "Message too large");
    await this.open().receive(conn, message);
  }

  webSocketClose(ws: WebSocket): void {
    this.gone(ws);
  }

  webSocketError(ws: WebSocket): void {
    this.gone(ws);
  }

  private gone(ws: WebSocket): void {
    const conn = this.conns.get(ws);
    if (!conn) return;
    this.conns.delete(ws);
    // Not after the end, when there is no session left to leave.
    if (this.ctx.storage.kv.get("session")) this.open().left(conn);
  }

  async alarm(): Promise<void> {
    const { data, error } = await storage.from("sessions").select("id").eq("id", this.ctx.storage.kv.get("session")).neq("status", "expired");
    if (error || data.length) await this.ctx.storage.setAlarm(Date.now() + CHECK_MS);
    else await this.end();
  }

  // --- For the routes (live.ts) ---

  async deckUpdated(sessionId: string, deck: DeckChange): Promise<void> {
    await this.open(sessionId).deckUpdated(deck);
  }

  async deckMoved(sessionId: string, pdfUrl: string): Promise<void> {
    this.open(sessionId).deckMoved(pdfUrl);
  }

  async end(sessionId?: string): Promise<void> {
    await this.open(sessionId).end();
    this.room = null;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  putBlob(sessionId: string, sha: string, bytes: Uint8Array): Promise<{ ok: true } | { error: string }> {
    return this.open(sessionId).putBlob(sha, bytes);
  }

  getBlob(sessionId: string, sha: string): Promise<Uint8Array | null> {
    return this.open(sessionId).getBlob(sha);
  }
}
