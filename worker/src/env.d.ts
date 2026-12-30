declare module "*.md" {
  const text: string;
  export default text;
}
declare module "*.txt" {
  const text: string;
  export default text;
}
interface WebSocket {
  accept(): void;
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
}
declare class WebSocketPair {
  0: WebSocket;
  1: WebSocket;
}
declare class FixedLengthStream extends TransformStream<Uint8Array, Uint8Array> {
  constructor(length: number);
}
declare class WebSocketRequestResponsePair {
  constructor(request: string, response: string);
}
interface DurableObjectState {
  storage: {
    kv: {
      get(key: string): unknown;
      put(key: string, value: unknown): void;
      delete(key: string): boolean;
      list(options: { prefix: string }): Iterable<[string, unknown]>;
    };
    getAlarm(): Promise<number | null>;
    setAlarm(time: number): Promise<void>;
    deleteAlarm(): Promise<void>;
    deleteAll(): Promise<void>;
  };
  acceptWebSocket(ws: WebSocket): void;
  getWebSockets(): WebSocket[];
  setWebSocketAutoResponse(pair: WebSocketRequestResponsePair): void;
}

declare module "cloudflare:workers" {
  export class DurableObject {
    protected ctx: DurableObjectState;
    constructor(ctx: DurableObjectState, env: unknown);
  }
  interface RateLimit {
    limit(options: { key: string }): Promise<{ success: boolean }>;
  }
  interface Rooms {
    jurisdiction(name: string): Rooms;
    idFromName(name: string): unknown;
    get(id: unknown): import("./room.js").SessionRoom;
  }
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
    put(key: string, data: Uint8Array | ReadableStream, opts?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
    get(key: string, opts?: { range?: Headers }): Promise<R2ObjectBody | null>;
    head(key: string): Promise<R2Object | null>;
    delete(keys: string[]): Promise<void>;
  }
  export function waitUntil(work: Promise<unknown>): void;
  export const env: {
    EMAIL: { send(mail: { from: { name: string; email: string }; to: string; subject: string; text: string; html: string }): Promise<unknown> };
    ASSETS: { fetch(request: Request | string): Promise<Response> };
    ROOMS: Rooms;
    DB: D1Database;
    FILES: R2Bucket;
    BACKUPS: R2Bucket;
    CODES: RateLimit;
    GUESSES: RateLimit;
    UPLOADS: RateLimit;
    VERSION: { timestamp?: string };
  };
}
declare module "cloudflare:node" {
  export function handleAsNodeRequest(port: number, request: Request): Promise<Response>;
}
