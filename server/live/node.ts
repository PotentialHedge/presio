// Live sessions on Node: every room in this process, for as long as it runs. After
// a restart the windows reconnect, and the presenter's gives back what was lost.

import type http from "node:http";
import { nanoid } from "nanoid";
import { WebSocket, WebSocketServer } from "ws";
import type { Db } from "../local/sqlClient.js";
import type { HistoryBucket } from "./historyStore.js";
import { livePath } from "./path.js";
import { Room } from "./room.js";
import { MAX_INCOMING_BYTES, type Conn, type Live, type RoomStore } from "./types.js";

const NOTHING_KEPT: RoomStore = { put() {}, delete() {}, list: () => [], clear() {} };
/** A connection that went quiet without closing (a laptop shut) is let go after
 *  this long; windows send a ping three times as often. */
const QUIET_MS = 60_000;

class NodeConn implements Conn {
  readonly id = nanoid(20);
  data = {};
  lastHeard = Date.now();
  constructor(readonly ws: WebSocket) {}
  save() {}
  send(text: string) {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(text);
  }
  close(code: number, reason: string) {
    this.ws.close(code, reason);
  }
  get buffered() {
    return this.ws.bufferedAmount;
  }
}

export class NodeLive implements Live {
  private rooms = new Map<string, { room: Room; conns: Map<string, NodeConn> }>();

  constructor(private db: Db) {}

  /** Takes the WebSockets that arrive at `server`. */
  attach(server: http.Server): void {
    const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_INCOMING_BYTES });
    server.on("upgrade", (req, socket, head) => {
      const code = livePath(new URL(req.url ?? "/", "http://localhost").pathname);
      if (!code) return socket.destroy();
      sockets.handleUpgrade(req, socket, head, (ws) => this.connect(code, ws));
    });
    setInterval(() => {
      const now = Date.now();
      for (const { conns } of this.rooms.values()) {
        for (const conn of conns.values()) if (now - conn.lastHeard > QUIET_MS) conn.ws.terminate();
      }
    }, QUIET_MS / 2).unref();
  }

  private open(sessionId: string) {
    let entry = this.rooms.get(sessionId);
    if (!entry) {
      const conns = new Map<string, NodeConn>();
      const files = this.db.storage.from("presentations") as unknown as HistoryBucket;
      entry = { conns, room: new Room({ sessionId, db: this.db, files, store: NOTHING_KEPT, conns: () => conns }) };
      this.rooms.set(sessionId, entry);
    }
    return entry;
  }

  private connect(sessionId: string, ws: WebSocket): void {
    const conn = new NodeConn(ws);
    const { room, conns } = this.open(sessionId);
    conns.set(conn.id, conn);
    ws.on("message", (data, isBinary) => {
      conn.lastHeard = Date.now();
      if (isBinary) return;
      const text = data.toString();
      if (text === "ping") conn.send("pong");
      else void room.receive(conn, text);
    });
    ws.on("close", () => {
      conns.delete(conn.id);
      room.left(conn);
      // Nobody ever got in: a code that isn't one, or an ended session's.
      if (!conns.size && !room.exists) this.rooms.delete(sessionId);
    });
    ws.on("error", () => ws.terminate());
  }

  async deckUpdated(sessionId: string, deck: Parameters<Live["deckUpdated"]>[1]) {
    await this.rooms.get(sessionId)?.room.deckUpdated(deck);
  }
  async deckMoved(sessionId: string, pdfUrl: string) {
    this.rooms.get(sessionId)?.room.deckMoved(pdfUrl);
  }
  async end(sessionId: string) {
    // Also without a room: its histories are in the file store.
    await this.open(sessionId).room.end();
    this.rooms.delete(sessionId);
  }
  putBlob(sessionId: string, sha: string, bytes: Uint8Array) {
    return this.open(sessionId).room.putBlob(sha, bytes);
  }
  getBlob(sessionId: string, sha: string) {
    return this.open(sessionId).room.getBlob(sha);
  }
}
