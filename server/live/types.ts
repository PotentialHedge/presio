// A live session is a room (room.ts), one per session, that windows connect to
// over a WebSocket at /api/live/<code>. The room is given its connections and a
// store, and knows nothing of what hosts it: a map in this process on Node
// (node.ts), a Durable Object on Workers (worker/src/room.ts).
//
// Messages are JSON text: { e: event, d: data, id?: number }. A message with an id
// is answered with { r: id, d: reply }. The room may send several as an array.
// "ping" is answered with "pong", by the host.

import type { Db } from "../local/sqlClient.js";
import type { SlideZoom } from "../validation.js";
import type { HistoryBucket } from "./historyStore.js";

/** The largest message a window may send. */
export const MAX_INCOMING_BYTES = 1024 * 1024;

/** Close codes after which a window doesn't come back. */
export const CLOSE_ENDED = 4000;
export const CLOSE_NOT_FOUND = 4404;
/** Something is wrong here, for the moment. */
export const CLOSE_TRY_AGAIN = 1011;
/** It couldn't keep up, and gets the current state when it reconnects. */
export const CLOSE_SLOW = 4008;

/** What is remembered of a connection for as long as it lasts. Small: a Durable
 *  Object keeps it on the socket itself (at most 16 KB) while it sleeps. */
export interface ConnData {
  /** Set by joining; the room has at most one controller. */
  role?: "controller" | "viewer";
  /** The plugins this viewer has frames for (presio.viewers). */
  plugins?: string[];
  /** Whose audience slots it writes (audience.ts). */
  viewerId?: string;
  /** The controller's zoom into the current slide, while zoomed in. */
  zoom?: SlideZoom;
}

/** One window's connection. */
export interface Conn {
  /** Also a viewer's address for the presenter's plugins. */
  readonly id: string;
  data: ConnData;
  /** Call after changing `data`. */
  save(): void;
  send(text: string): void;
  close(code: number, reason: string): void;
  /** Bytes sent that haven't left yet. */
  readonly buffered: number;
}

/** What a room keeps through a restart, where its host can. */
export interface RoomStore {
  put(key: string, value: unknown): void;
  delete(key: string): void;
  /** Everything whose key starts with `prefix`. */
  list(prefix: string): Iterable<[string, unknown]>;
  clear(): void;
}

export interface RoomHost {
  sessionId: string;
  db: Db;
  /** Where plugin histories and their blobs are kept. */
  files: HistoryBucket;
  store: RoomStore;
  /** The open connections, by id. */
  conns(): ReadonlyMap<string, Conn>;
}

/** What changed about a session's deck. */
export interface DeckChange {
  filename: string;
  totalSlides: number;
  /** Where the new version is; a URL-backed deck keeps its address. */
  pdfUrl?: string;
}

/** The rooms, for the HTTP routes. A session nobody is connected to is fine. */
export interface Live {
  /** The deck was replaced: everyone loads the new one. */
  deckUpdated(sessionId: string, deck: DeckChange): Promise<void>;
  /** Same slides at a new address: nobody has to load anything. */
  deckMoved(sessionId: string, pdfUrl: string): Promise<void>;
  /** The session is over: tells everyone, and forgets it. */
  end(sessionId: string): Promise<void>;
  putBlob(sessionId: string, sha: string, bytes: Uint8Array): Promise<{ ok: true } | { error: string }>;
  getBlob(sessionId: string, sha: string): Promise<Uint8Array | null>;
}
