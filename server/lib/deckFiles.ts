// A shared deck's files. Every version gets a path of its own and is never
// overwritten: viewers load slides by range throughout a talk, so a replaced
// file has to stay as it was for a while.
//
// What isn't, or isn't any more, some deck's current file is listed in
// `stale_files` with a time to delete it. A new file is listed before it is
// uploaded and taken off once its deck points to it, so whatever fails or stops
// in between, nothing is left behind.

import { nanoid } from "nanoid";
import type { Db } from "../local/sqlClient.js";

/** How long a replaced file stays: a talk's viewers may still be on it. */
const KEEP_MS = 24 * 60 * 60 * 1000;
/** Replaced versions kept per deck; saving notes makes one each time. */
const MAX_OLD_VERSIONS = 20;
/** Rows per statement: D1 takes at most 100 parameters. */
const BATCH = 50;

const files = (db: Db) => db.storage.from("presentations");

/** Where viewers load a deck's file from. */
export const deckUrl = (db: Db, path: string): string => files(db).getPublicUrl(path).data.publicUrl;

/** Lists a file to be deleted a day from now. `sessionId` is whose it was. */
export async function listForDeletion(db: Db, sessionId: string, path: string): Promise<boolean> {
  const { error } = await db
    .from("stale_files")
    .upsert({ path, session_id: sessionId, delete_after: new Date(Date.now() + KEEP_MS).toISOString() }, { onConflict: "path" });
  if (error) console.error(`Couldn't list ${path} for deletion:`, error.message);
  return !error;
}

/** Deletes files, and their place on the list. */
async function removeStale(db: Db, paths: string[]): Promise<void> {
  for (let i = 0; i < paths.length; i += BATCH) {
    const batch = paths.slice(i, i + BATCH);
    const { error } = await files(db).remove(batch);
    // Still listed, so the next sweep tries again.
    if (error) console.error("Couldn't delete files:", error.message);
    else await db.from("stale_files").delete().in("path", batch);
  }
}

/** Stores a new version of a deck. It is kept only once `keepDeckFile` is
 *  called, when the deck points to it. Null when it couldn't be stored. */
export const storeDeckFile = (db: Db, sessionId: string, data: Buffer): Promise<string | null> =>
  storeFile(db, sessionId, `decks/${sessionId}/${nanoid(32)}.pdf`, data);

export async function storeFile(db: Db, sessionId: string, path: string, data: Buffer): Promise<string | null> {
  if (!(await listForDeletion(db, sessionId, path))) return null;
  const { error } = await files(db).upload(path, data, { contentType: "application/pdf", upsert: false });
  if (!error) return path;
  console.error("Failed to store a deck:", error.message);
  await removeStale(db, [path]);
  return null;
}

/** The deck now points to `path`. */
export async function keepDeckFile(db: Db, path: string): Promise<void> {
  await db.from("stale_files").delete().eq("path", path);
}

/** The deck will never point to `path` after all. */
export const discardDeckFile = (db: Db, path: string): Promise<void> => removeStale(db, [path]);

/** The deck is about to stop using `path`: call it before it does. */
export async function retireDeckFile(db: Db, sessionId: string, path: string): Promise<boolean> {
  return listForDeletion(db, sessionId, path);
}

/** Deletes a deck's oldest versions beyond MAX_OLD_VERSIONS. */
export async function pruneOldVersions(db: Db, sessionId: string, current: string): Promise<void> {
  const { data } = await db.from("stale_files").select("path, created_at").eq("session_id", sessionId).neq("path", current);
  const newestFirst = ((data ?? []) as { path: string; created_at: string }[]).sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  await removeStale(db, newestFirst.slice(MAX_OLD_VERSIONS).map((f) => f.path));
}

/** The sessions are over: deletes every replaced version at once. */
export async function removeOldVersions(db: Db, sessionIds: string[]): Promise<void> {
  for (let i = 0; i < sessionIds.length; i += BATCH) {
    const { data } = await db.from("stale_files").select("path").in("session_id", sessionIds.slice(i, i + BATCH));
    await removeStale(db, ((data ?? []) as { path: string }[]).map((f) => f.path));
  }
}

/** The hourly sweep of what is due. Returns how many files went. */
export async function sweepStaleFiles(db: Db): Promise<number> {
  const { data } = await db.from("stale_files").select("path").lt("delete_after", new Date().toISOString());
  const due = ((data ?? []) as { path: string }[]).map((f) => f.path);
  let removed = 0;
  for (let i = 0; i < due.length; i += BATCH) {
    const batch = due.slice(i, i + BATCH);
    // A deck can still point to a listed file if replacing it stopped halfway.
    const decks = await db.from("sessions").select("pdf_path").in("pdf_path", batch).neq("status", "expired");
    const handouts = await db.from("handouts").select("pdf_path").in("pdf_path", batch);
    if (decks.error || handouts.error) return removed;
    const live = new Set([...decks.data, ...handouts.data].map((r: { pdf_path: string }) => r.pdf_path));
    const unused = batch.filter((path) => !live.has(path));
    await removeStale(db, unused);
    for (const path of live) await keepDeckFile(db, path);
    removed += unused.length;
  }
  return removed;
}
