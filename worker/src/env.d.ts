declare module "*.md" {
  const text: string;
  export default text;
}
declare module "*.txt" {
  const text: string;
  export default text;
}
declare module "cloudflare:workers" {
  interface D1Statement {
    bind(...params: unknown[]): D1Statement;
    all(): Promise<{ results: Record<string, unknown>[] }>;
    run(): Promise<{ meta: { changes: number } }>;
  }
  interface D1Database {
    prepare(sql: string): D1Statement;
  }
  interface R2Object {
    size: number;
    httpEtag: string;
    range?: { offset?: number; length?: number };
  }
  interface R2ObjectBody extends R2Object {
    body: ReadableStream;
    blob(): Promise<Blob>;
  }
  interface R2Bucket {
    put(key: string, data: Uint8Array, opts?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
    get(key: string, opts?: { range?: Headers }): Promise<R2ObjectBody | null>;
    head(key: string): Promise<R2Object | null>;
    delete(keys: string[]): Promise<void>;
  }
  export function waitUntil(work: Promise<unknown>): void;
  export const env: {
    EMAIL: { send(mail: { from: { name: string; email: string }; to: string; subject: string; text: string; html: string }): Promise<unknown> };
    ASSETS: { fetch(request: Request | string): Promise<Response> };
    DB: D1Database;
    FILES: R2Bucket;
    VERSION: { timestamp?: string };
  };
}
declare module "cloudflare:node" {
  export function handleAsNodeRequest(port: number, request: Request): Promise<Response>;
}
