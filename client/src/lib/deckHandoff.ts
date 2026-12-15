// Short-lived in-memory handoff for a PDF that was just opened on one route
// (Home upload, /present?from=<url>) and is about to be presented on /s/:id.
//
// Avoids destroying the parsed PDFDocumentProxy only to immediately re-read
// the 35 MB file from IndexedDB or re-download it from the network and parse
// it a second time. Holds at most one entry at a time and cleans it up if
// never claimed.

import type { PDFDocumentProxy } from "pdfjs-dist";
import { destroyPdf } from "./pdf";

export interface StashedDeck {
  pdf: PDFDocumentProxy;
  filename: string;
  totalSlides: number;
  /** Local decks: the in-memory Blob (so Presentation can mint an object URL
   *  without reading the file back from IndexedDB). */
  blob?: Blob;
}

const TTL_MS = 60_000;

let entry: { key: string; deck: StashedDeck; timer: ReturnType<typeof setTimeout> } | null = null;

function clear(destroy: boolean) {
  if (!entry) return;
  clearTimeout(entry.timer);
  if (destroy) destroyPdf(entry.deck.pdf);
  entry = null;
}

/** Remember an already-opened PDF under `key` (local deck id or remote URL). */
export function stashOpenedPdf(key: string, deck: StashedDeck): void {
  clear(entry?.deck.pdf !== deck.pdf);
  const timer = setTimeout(() => clear(true), TTL_MS);
  entry = { key, deck, timer };
}

/** Claim a previously stashed PDF for `key`, or null if none matches. */
export function takeOpenedPdf(key: string): StashedDeck | null {
  if (!entry || entry.key !== key) return null;
  const { deck } = entry;
  clear(false);
  return deck;
}
