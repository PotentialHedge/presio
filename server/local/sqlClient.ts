// Drop-in replacement for the Supabase client (server/supabase.ts), structurally
// compatible with the subset of SupabaseClient the routes call — see
// server/test/fakeSupabase.ts for the in-memory version of the same shape used
// by tests. It runs on any SQLite and any file store: localClient.ts gives it
// the local ones, worker/src/storage.ts D1 and R2.
import { LocalQuery, type SqlDriver, type UpsertOptions } from "./queryBuilder.js";

/** The slice of a Supabase Storage bucket the routes use. Failures are returned,
 *  as its client does. */
export interface Bucket {
  upload(
    objectPath: string,
    data: Buffer,
    opts?: { contentType?: string; upsert?: boolean },
  ): Promise<{ data: { path: string } | null; error: { message: string } | null }>;
  download(objectPath: string): Promise<{ data: Blob | null; error: { message: string } | null }>;
  remove(objectPaths: string[]): Promise<{ data: null; error: { message: string } | null }>;
  getPublicUrl(objectPath: string): { data: { publicUrl: string } };
}

export function createSqlClient(db: SqlDriver, createBucket: (name: string) => Bucket) {
  return {
    from(table: string) {
      return {
        select: (cols?: string, opts?: { count?: string; head?: boolean }) =>
          new LocalQuery(db, table, "select").select(cols, opts),
        insert: (payload: Record<string, unknown> | Record<string, unknown>[]) =>
          new LocalQuery(db, table, "insert", payload),
        // Always counts the rows it changed; Supabase does with `count`.
        update: (payload: Record<string, unknown>, _opts?: { count?: string }) => new LocalQuery(db, table, "update", payload),
        upsert: (payload: Record<string, unknown>, opts?: UpsertOptions) =>
          new LocalQuery(db, table, "upsert", payload, opts),
        delete: () => new LocalQuery(db, table, "delete"),
      };
    },

    storage: {
      from: createBucket,
    },

    auth: {
      // No GoTrue here, so every request is anonymous.
      // resolveOptionalUserId() treats this as "no owner" (fine, anonymous
      // sessions are allowed); requireUser() treats it as "not authenticated",
      // which correctly disables the login-gated routes (claim, PDF replace)
      // rather than crashing them.
      async getUser() {
        return { data: { user: null }, error: { message: "Accounts are not available" } };
      },
    },
  };
}
