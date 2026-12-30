// A shared deck's files. Every version gets a path of its own and is never
// overwritten: viewers load slides by range throughout a talk, so a replaced
// file has to stay as it was for a while.
//
// What isn't, or isn't any more, some deck's current file is listed in
// `stale_files` with a time to delete it. A new file is listed before it is
// uploaded and taken off once its deck points to it, so whatever fails or stops
// in between, nothing is left behind.

import { nanoid } from "nanoid";
import type { SupabaseClient } from "@supabase/supabase-js";

/** How long a replaced file stays: a talk's viewers may still be on it. */
const KEEP_MS = 24 * 60 * 60 * 1000;
/** Replaced versions kept per deck; saving notes makes one each time. */
const MAX_OLD_VERSIONS = 20;
/** Rows per statement: D1 takes at most 100 parameters. */
const BATCH = 50;

const files = (supabase: SupabaseClient) => supabase.storage.from("presentations");

/** Where viewers load a deck's file from. */
export const deckUrl = (supabase: SupabaseClient, path: string): string => files(supabase).getPublicUrl(path).data.publicUrl;

async function markStale(supabase: SupabaseClient, sessionId: string, path: string): Promise<boolean> {
  const { error } = await supabase
    .from("stale_files")
    .upsert({ path, session_id: sessionId, delete_after: new Date(Date.now() + KEEP_MS).toISOString() }, { onConflict: "path" });
  if (error) console.error(`Couldn't list ${path} for deletion:`, error.message);
  return !error;
}

/** Deletes files, and their place on the list. */
async function removeStale(supabase: SupabaseClient, paths: string[]): Promise<void> {
  for (let i = 0; i < paths.length; i += BATCH) {
    const batch = paths.slice(i, i + BATCH);
    const { error } = await files(supabase).remove(batch);
    // Still listed, so the next sweep tries again.
    if (error) console.error("Couldn't delete files:", error.message);
    else await supabase.from("stale_files").delete().in("path", batch);
  }
}

/** Stores a new version of a deck. It is kept only once `keepDeckFile` is
 *  called, when the deck points to it. Null when it couldn't be stored. */
export async function storeDeckFile(supabase: SupabaseClient, sessionId: string, data: Buffer): Promise<string | null> {
  const path = `decks/${sessionId}/${nanoid(32)}.pdf`;
  if (!(await markStale(supabase, sessionId, path))) return null;
  const { error } = await files(supabase).upload(path, data, { contentType: "application/pdf", upsert: false });
  if (!error) return path;
  console.error("Failed to store a deck:", error.message);
  await removeStale(supabase, [path]);
  return null;
}

/** The deck now points to `path`. */
export async function keepDeckFile(supabase: SupabaseClient, path: string): Promise<void> {
  await supabase.from("stale_files").delete().eq("path", path);
}

/** The deck will never point to `path` after all. */
export const discardDeckFile = (supabase: SupabaseClient, path: string): Promise<void> => removeStale(supabase, [path]);

/** The deck is about to stop using `path`: call it before it does. */
export async function retireDeckFile(supabase: SupabaseClient, sessionId: string, path: string): Promise<boolean> {
  return markStale(supabase, sessionId, path);
}

/** Deletes a deck's oldest versions beyond MAX_OLD_VERSIONS. */
export async function pruneOldVersions(supabase: SupabaseClient, sessionId: string, current: string): Promise<void> {
  const { data } = await supabase.from("stale_files").select("path, created_at").eq("session_id", sessionId).neq("path", current);
  const newestFirst = ((data ?? []) as { path: string; created_at: string }[]).sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  await removeStale(supabase, newestFirst.slice(MAX_OLD_VERSIONS).map((f) => f.path));
}

/** The sessions are over: deletes every replaced version at once. */
export async function removeOldVersions(supabase: SupabaseClient, sessionIds: string[]): Promise<void> {
  for (let i = 0; i < sessionIds.length; i += BATCH) {
    const { data } = await supabase.from("stale_files").select("path").in("session_id", sessionIds.slice(i, i + BATCH));
    await removeStale(supabase, ((data ?? []) as { path: string }[]).map((f) => f.path));
  }
}

/** The hourly sweep of what is due. Returns how many files went. */
export async function sweepStaleFiles(supabase: SupabaseClient): Promise<number> {
  const { data } = await supabase.from("stale_files").select("path").lt("delete_after", new Date().toISOString());
  const due = ((data ?? []) as { path: string }[]).map((f) => f.path);
  let removed = 0;
  for (let i = 0; i < due.length; i += BATCH) {
    const batch = due.slice(i, i + BATCH);
    // A deck can still point to a listed file if replacing it stopped halfway.
    const { data: rows, error } = await supabase.from("sessions").select("pdf_path").in("pdf_path", batch).neq("status", "expired");
    if (error) return removed;
    const live = new Set(((rows ?? []) as { pdf_path: string }[]).map((r) => r.pdf_path));
    const unused = batch.filter((path) => !live.has(path));
    await removeStale(supabase, unused);
    for (const path of live) await keepDeckFile(supabase, path);
    removed += unused.length;
  }
  return removed;
}
