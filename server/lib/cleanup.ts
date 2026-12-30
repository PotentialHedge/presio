import { sweepExpiredHandouts } from "../routes/handouts.js";
import { sweepStaleFiles } from "./deckFiles.js";
import { endSessions, type LiveDeps } from "./sessionLifecycle.js";

/** The hourly sweep: ends what is past its expiry, and deletes its files. */
export async function cleanupExpired(deps: LiveDeps): Promise<void> {
  // Only pick up sessions that are still active but past their expiry; rows
  // already marked 'expired' have been handled, so skip them.
  const { data: expired } = await deps.supabase
    .from("sessions")
    .select("id, pdf_path")
    .neq("status", "expired")
    .lt("expires_at", new Date().toISOString());

  if (expired?.length) {
    await endSessions(deps, expired);
    console.log(`Expired ${expired.length} session(s)`);
  }

  const files = await sweepStaleFiles(deps.supabase);
  if (files) console.log(`Deleted ${files} old deck file(s)`);

  const handouts = await sweepExpiredHandouts(deps.supabase);
  if (handouts) console.log(`Expired ${handouts} handout(s)`);
}
