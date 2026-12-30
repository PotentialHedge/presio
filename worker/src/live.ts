// The way to the rooms (room.ts), from the routes and from windows connecting.

import { env } from "cloudflare:workers";
import { livePath } from "../../server/live/path.js";
import { CLOSE_NOT_FOUND, type Live } from "../../server/live/types.js";
import type { SessionRoom } from "./room.js";
import { storage } from "./storage.js";

/** The session's room. Where rooms are is part of which room it is, so
 *  ROOMS_JURISDICTION must not change while sessions are live. */
function roomOf(sessionId: string): SessionRoom {
  const { ROOMS_JURISDICTION } = process.env;
  const rooms = ROOMS_JURISDICTION ? env.ROOMS.jurisdiction(ROOMS_JURISDICTION) : env.ROOMS;
  return rooms.get(rooms.idFromName(sessionId));
}

export const live: Live = {
  deckUpdated: (id, deck) => roomOf(id).deckUpdated(id, deck),
  deckMoved: (id, pdfUrl) => roomOf(id).deckMoved(id, pdfUrl),
  end: (id) => roomOf(id).end(id),
  putBlob: (id, sha, bytes) => roomOf(id).putBlob(id, sha, bytes),
  getBlob: (id, sha) => roomOf(id).getBlob(id, sha),
};

/** Connects a window to its session, or null when the request isn't for that. */
export async function connectLive(request: Request): Promise<Response | null> {
  const id = livePath(new URL(request.url).pathname);
  if (!id) return null;
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("Expected a WebSocket", { status: 426 });
  // Asked before reaching for the room, so a guessed code never makes one.
  const { data, error } = await storage.from("sessions").select("id").eq("id", id).neq("status", "expired");
  if (error) return new Response("Try again", { status: 503 });
  return data.length ? roomOf(id).fetch(request) : refuse();
}

/** Says so over a WebSocket: a page can't see why one didn't open. */
function refuse(): Response {
  const { 0: client, 1: server } = new WebSocketPair();
  server.accept();
  server.send(JSON.stringify({ e: "error", d: { message: "Session not found" } }));
  server.close(CLOSE_NOT_FOUND, "Session not found");
  return new Response(null, { status: 101, webSocket: client } as ResponseInit);
}
