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
    run(): Promise<unknown>;
  }
  interface D1Database {
    prepare(sql: string): D1Statement;
  }
  interface R2Bucket {
    put(key: string, data: Uint8Array, opts?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
    get(key: string): Promise<{ blob(): Promise<Blob> } | null>;
    delete(keys: string[]): Promise<void>;
  }
  export const env: {
    ASSETS: { fetch(request: Request | string): Promise<Response> };
    DB: D1Database;
    FILES: R2Bucket;
    VERSION: { timestamp?: string };
  };
}
declare module "cloudflare:node" {
  export function handleAsNodeRequest(port: number, request: Request): Promise<Response>;
}
