// Decks on their way to the server. From the page: it asks for an upload where it
// is about to use it (which checks that it may), sends the bytes with
// PUT /api/uploads/<id>, which streams them to storage, and names the id in the
// request that uses them. Nothing is held in memory, so the page also says how many
// pages there are; it has the deck open. From scripts: a multipart form, as ever,
// read in memory and counted here.
//
// An upload is a file listed for deletion (deckFiles.ts) until a deck uses it. Its
// `session_id` there says how far it is.

import type express from "express";
import { nanoid } from "nanoid";
import type { Db } from "../local/sqlClient.js";
import { isValidTotalSlides, MAX_PDF_BYTES } from "../validation.js";
import { listForDeletion, storeFile } from "./deckFiles.js";
import { countDeckPages } from "./pdfDoc.js";
import { isPdfUpload } from "./upload.js";

const NEW = "upload:new";
const SENDING = "upload:sending";
const SENT = "upload:sent";
const USED = "upload:used";

const UPLOAD_ID_RE = /^[\w-]{32}$/;
const pathOf = (id: string) => `decks/${id}.pdf`;

/** Moves an upload on; false when it wasn't at `from`. */
async function advance(db: Db, id: string, from: string, to: string): Promise<boolean> {
  const { count } = await db.from("stale_files").update({ session_id: to }).eq("path", pathOf(id)).eq("session_id", from);
  return count === 1;
}

/** Answers with the id for one upload. The caller has made sure it is welcome. */
export async function offerUpload(db: Db, res: express.Response): Promise<void> {
  const id = nanoid(32);
  if (await listForDeletion(db, NEW, pathOf(id))) res.json({ upload: id });
  else res.status(500).json({ error: "Failed to start the upload" });
}

/** The upload `PUT <pathname>` is for, or null. */
export const uploadIn = (pathname: string): string | null => /^\/api\/uploads\/([^/]+)$/.exec(pathname)?.[1] ?? null;

class NotAPdf extends Error {}

/** Passes a PDF through, and stops at anything else. */
function onlyPdf(): TransformStream<Uint8Array, Uint8Array> {
  // Readers accept a header anywhere in the first kilobyte.
  const HEAD = 1024;
  let head: Uint8Array | null = new Uint8Array(0);
  const check = (bytes: Uint8Array) => {
    if (!Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, HEAD)).includes("%PDF-")) throw new NotAPdf();
  };
  return new TransformStream({
    transform(chunk, out) {
      if (!head) return out.enqueue(chunk);
      const joined = Buffer.concat([head, chunk]);
      if (joined.length < HEAD) {
        head = joined;
        return;
      }
      check(joined);
      head = null;
      out.enqueue(joined);
    },
    flush(out) {
      if (!head) return;
      check(head);
      out.enqueue(head);
    },
  });
}

/** Streams an upload to storage. Returns the answer: a status, and what is wrong. */
export async function receiveUpload(
  db: Db,
  id: string,
  body: ReadableStream<Uint8Array> | null,
  contentLength: string | null | undefined,
): Promise<{ status: number; error?: string }> {
  const size = Number(contentLength);
  if (!contentLength || !Number.isInteger(size) || size <= 0 || !body) return { status: 411, error: "A PDF file is required" };
  if (size > MAX_PDF_BYTES) return { status: 413, error: `PDF exceeds the ${MAX_PDF_BYTES / 1024 / 1024}MB limit` };
  if (!UPLOAD_ID_RE.test(id) || !(await advance(db, id, NEW, SENDING))) return { status: 404, error: "No such upload" };
  try {
    const { error } = await db.storage.from("presentations").uploadStream(pathOf(id), body.pipeThrough(onlyPdf()), size);
    if (error) throw error.cause ?? new Error(error.message);
  } catch (err) {
    // It may be tried again.
    await advance(db, id, SENDING, NEW);
    if (err instanceof NotAPdf) return { status: 400, error: "File must be a PDF" };
    console.error("Upload failed:", err);
    return { status: 400, error: "The upload didn't complete. Check your connection and try again." };
  }
  await advance(db, id, SENDING, SENT);
  return { status: 200 };
}

export type ReceivedDeck = { ok: true; path: string; totalSlides: number } | { ok: false; status: number; error: string };

/**
 * The deck a request brings: the upload it names, or the file in its form. It is
 * stored, and stays only once something points to it and keepDeckFile is called.
 */
export async function receivedDeck(db: Db, req: express.Request): Promise<ReceivedDeck> {
  const { upload } = req.body ?? {};
  if (typeof upload === "string") {
    const totalSlides = Number(req.body.total_slides);
    if (!isValidTotalSlides(totalSlides)) return { ok: false, status: 400, error: "A valid total_slides is required" };
    // Once only: two decks on one file would lose it together.
    if (!UPLOAD_ID_RE.test(upload) || !(await advance(db, upload, SENT, USED))) return { ok: false, status: 400, error: "That upload isn't there" };
    return { ok: true, path: pathOf(upload), totalSlides };
  }

  const { file } = req;
  if (!isPdfUpload(file)) return { ok: false, status: 400, error: "A PDF file is required" };
  const pages = await countDeckPages(file.buffer);
  if (!pages.ok) return pages;
  const path = await storeFile(db, USED, pathOf(nanoid(32)), file.buffer);
  return path ? { ok: true, path, totalSlides: pages.totalSlides } : { ok: false, status: 500, error: "Failed to upload PDF" };
}
