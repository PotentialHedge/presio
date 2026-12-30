// Replacing the PDF of a deck the server hosts, keeping its id, code,
// controller token and passphrase. POST /api/sessions/:id/pdf and
// POST /api/present's update mode both land here.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Server } from "socket.io";
import { deckUrl, discardDeckFile, keepDeckFile, pruneOldVersions, retireDeckFile, storeDeckFile } from "./deckFiles.js";
import { forgetDeckRetained, type SocketState } from "../socket/index.js";

/** The current slide, kept within a deck of `totalSlides`. */
export function clampSlide(current: number | null | undefined, totalSlides: number): number {
  return Math.min(Math.max(current ?? 1, 1), totalSlides);
}

/**
 * The deck changed: forget what plugins retained for the old one (drawings,
 * keyed by slide number) and tell everyone in the room, who reload it live.
 * `pdfUrl` is where the new one is; a URL-backed deck keeps its address.
 */
export function announceDeck(
  { io, socketState }: { io?: Server | null; socketState?: SocketState },
  sessionId: string,
  deck: { filename: string; totalSlides: number; pdfUrl?: string },
): void {
  if (socketState) forgetDeckRetained(socketState, sessionId);
  io?.to(sessionId).emit("deck_updated", deck);
}

type Replaced = { ok: true; pdfUrl: string } | { ok: false; status: number; error: string };

/**
 * Stores a new version of the deck and points its row to it, with the new page
 * count (and title, when given) and the current slide clamped into range.
 */
export async function replaceHostedPdf(
  supabase: SupabaseClient,
  row: { id: string; pdf_path: string; current_slide: number | null },
  upload: { buffer: Buffer; totalSlides: number; filename?: string },
): Promise<Replaced> {
  const path = await storeDeckFile(supabase, row.id, upload.buffer);
  if (!path || !(await retireDeckFile(supabase, row.id, row.pdf_path))) {
    if (path) await discardDeckFile(supabase, path);
    return { ok: false, status: 500, error: "Failed to save PDF" };
  }

  // Only while the session is live and the deck still the one we saw: it may
  // have ended, or been replaced by someone else, during the upload.
  const { error, count } = await supabase
    .from("sessions")
    .update(
      {
        pdf_path: path,
        total_slides: upload.totalSlides,
        current_slide: clampSlide(row.current_slide, upload.totalSlides),
        ...(upload.filename ? { filename: upload.filename } : {}),
      },
      { count: "exact" },
    )
    .eq("id", row.id)
    .eq("pdf_path", row.pdf_path)
    .neq("status", "expired");
  if (error) return { ok: false, status: 500, error: "Failed to update session" };
  if (!count) {
    await discardDeckFile(supabase, path);
    return { ok: false, status: 409, error: "The presentation ended or its deck changed during the upload. Try again." };
  }
  await keepDeckFile(supabase, path);
  await pruneOldVersions(supabase, row.id, path);
  return { ok: true, pdfUrl: deckUrl(supabase, path) };
}
