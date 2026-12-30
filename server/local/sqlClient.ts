// The client the routes use for rows and files, shaped like the slice of
// Supabase's that Presio 3 used. It runs on any SQLite and any file store:
// localClient.ts gives it the local ones, worker/src/storage.ts D1 and R2.
// server/test/fakeDb.ts is the in-memory version for tests.
import { LocalQuery, type SqlDriver, type UpsertOptions } from "./queryBuilder.js";

/** A store of files. Failures are returned, not thrown. */
export interface Bucket {
  upload(
    objectPath: string,
    data: Buffer,
    opts?: { contentType?: string; upsert?: boolean },
  ): Promise<{ data: { path: string } | null; error: { message: string } | null }>;
  /** The same from a stream of `size` bytes, without holding them in memory. */
  uploadStream(objectPath: string, data: ReadableStream<Uint8Array>, size: number): Promise<{ error: { message: string; cause?: unknown } | null }>;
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
        update: (payload: Record<string, unknown>) => new LocalQuery(db, table, "update", payload),
        upsert: (payload: Record<string, unknown>, opts?: UpsertOptions) =>
          new LocalQuery(db, table, "upsert", payload, opts),
        delete: () => new LocalQuery(db, table, "delete"),
      };
    },

    storage: {
      from: createBucket,
    },
  };
}

export type Db = ReturnType<typeof createSqlClient>;
