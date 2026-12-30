// D1 and R2 behind the client the routes use (server/local/sqlClient.ts).

import { env } from "cloudflare:workers";
import type { SqlDriver } from "../../server/local/queryBuilder.js";
import { createSqlClient, type Bucket } from "../../server/local/sqlClient.js";

export const d1: SqlDriver = {
  all: async (sql, params) => (await env.DB.prepare(sql).bind(...params).all()).results,
  run: async (sql, params) => (await env.DB.prepare(sql).bind(...params).run()).meta.changes,
};

/** How many files R2 deletes per call. */
const DELETE_BATCH = 1000;

const failed = (err: unknown) => ({ data: null, error: { message: (err as Error).message } });

/** There is one R2 bucket, so the client's bucket name says nothing here. */
const createBucket = (): Bucket => ({
  async upload(path, data, opts) {
    try {
      await env.FILES.put(path, data, { httpMetadata: { contentType: opts?.contentType } });
      return { data: { path }, error: null };
    } catch (err) {
      return failed(err);
    }
  },
  async uploadStream(path, data, size) {
    try {
      // R2 wants to know the length beforehand. A different one is an error.
      const sized = new FixedLengthStream(size);
      const [, sent] = await Promise.allSettled([
        env.FILES.put(path, sized.readable, { httpMetadata: { contentType: "application/pdf" } }),
        data.pipeTo(sized.writable),
      ]);
      if (sent.status === "rejected") throw sent.reason;
      return { error: null };
    } catch (err) {
      return { error: { message: (err as Error).message, cause: err } };
    }
  },
  async download(path) {
    try {
      const object = await env.FILES.get(path);
      return object ? { data: await object.blob(), error: null } : failed(new Error("Object not found"));
    } catch (err) {
      return failed(err);
    }
  },
  async remove(paths) {
    try {
      for (let i = 0; i < paths.length; i += DELETE_BATCH) await env.FILES.delete(paths.slice(i, i + DELETE_BATCH));
      return { data: null, error: null };
    } catch (err) {
      return failed(err);
    }
  },
  getPublicUrl: (path) => ({ data: { publicUrl: `/files/${path}` } }),
});

export const storage = createSqlClient(d1, createBucket);
