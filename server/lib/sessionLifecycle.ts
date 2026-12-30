// Ending a presentation, the one way: by its controller (DELETE
// /api/sessions/:id) or by the hourly sweep of expired ones (index.ts).

import type { Db } from "../local/sqlClient.js";
import type { Live } from "../live/types.js";
import { removeOldVersions } from "./deckFiles.js";

export interface LiveDeps {
  db: Db;
  live: Live;
}

/** Rows ended per statement: D1 takes at most 100 parameters. */
const BATCH = 50;

/**
 * Removes the sessions' PDFs, marks them expired (the rows are kept as a
 * record), and tells every window still connected before dropping it. Without
 * the last step a presentation that ends mid-use just goes dead: the
 * controller's events are silently discarded once its registration is cleared,
 * with no feedback to anyone.
 */
export async function endSessions(
  { db, live }: LiveDeps,
  sessions: { id: string; pdf_path: string | null; local: boolean }[],
): Promise<void> {
  if (!sessions.length) return;
  const paths = sessions.map((s) => s.pdf_path).filter((p): p is string => !!p);
  if (paths.length) await db.storage.from("presentations").remove(paths);
  await removeOldVersions(db, sessions.map((s) => s.id));
  for (let i = 0; i < sessions.length; i += BATCH) {
    const ids = sessions.slice(i, i + BATCH).map((s) => s.id);
    await db.from("sessions").update({ status: "expired" }).in("id", ids);
  }
  // A local deck was never live here.
  for (const { id, local } of sessions) if (!local) await live.end(id);
}
