// The live connection to a shared session (server/live/): a WebSocket at
// /api/live/<code> carrying JSON, { e: event, d: data, id? }, with { r: id, d } in
// answer to a message that has an id. The server may send several as an array.

type Listener = (data: never) => void;

interface Message {
  e?: string;
  d?: unknown;
  r?: number;
}

/** Asked this often whether the other end is still there: a connection that broke
 *  without closing (a phone changing networks) otherwise looks fine. */
const PING_MS = 20_000;
const PONG_MS = 10_000;
/** How long before trying again, growing up to the second. A little random, so an
 *  audience that lost the server together doesn't come back in one instant. */
const RETRY_MS = [500, 5000] as const;
/** Something that goes stale isn't sent while this much is still waiting to. */
const BACKED_UP_BYTES = 64 * 1024;
/** The server's word that coming back is no use: ended, or no such session. */
const FINAL_CODES = [4000, 4404];

class LiveSocket {
  connected = false;
  private session: string | null = null;
  private ws: WebSocket | null = null;
  private listeners = new Map<string, Set<Listener>>();
  private answers = new Map<number, (data: unknown) => void>();
  private nextId = 1;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private attempts = 0;
  private pinger: ReturnType<typeof setInterval> | undefined;
  private pong: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    if (typeof window === "undefined") return;
    // Back online, or back in front: no need to wait out the retry.
    const now = () => {
      if (this.session && !this.ws) this.open();
    };
    window.addEventListener("online", now);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) now();
    });
  }

  on(event: string, listener: Listener): void {
    const set = this.listeners.get(event) ?? new Set();
    this.listeners.set(event, set.add(listener));
  }

  off(event: string, listener?: Listener): void {
    if (listener) this.listeners.get(event)?.delete(listener);
    else this.listeners.delete(event);
  }

  /** Connect to a session, and stay connected until disconnect(). */
  connect(session: string): void {
    if (this.session === session) return;
    this.disconnect();
    this.session = session;
    this.attempts = 0;
    this.open();
  }

  disconnect(): void {
    this.session = null;
    clearTimeout(this.retry);
    this.drop();
  }

  /** Send a message. While disconnected it's dropped: whoever sends it makes up for
   *  that on joining again. */
  emit(event: string, data?: unknown): void {
    this.sendText(JSON.stringify({ e: event, d: data }));
  }

  /** For what goes stale (a laser position): skipped rather than queued. */
  readonly volatile = {
    emit: (event: string, data?: unknown): void => {
      if ((this.ws?.bufferedAmount ?? 0) < BACKED_UP_BYTES) this.emit(event, data);
    },
  };

  /** Send a message and wait for its answer, at most `ms`. */
  ask<T>(event: string, data: unknown, ms: number): Promise<T> {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.answers.delete(id);
        reject(new Error("No answer from the server"));
      }, ms);
      this.answers.set(id, (reply) => {
        clearTimeout(timer);
        resolve(reply as T);
      });
      this.sendText(JSON.stringify({ e: event, d: data, id }));
    });
  }

  private sendText(text: string): void {
    if (this.connected) this.ws?.send(text);
  }

  private fire(event: string, data?: unknown): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) listener(data as never);
  }

  private open(): void {
    clearTimeout(this.retry);
    const { protocol, host } = window.location;
    const ws = new WebSocket(`${protocol === "https:" ? "wss" : "ws"}://${host}/api/live/${encodeURIComponent(this.session!)}`);
    this.ws = ws;
    ws.onopen = () => {
      this.attempts = 0;
      this.connected = true;
      this.pinger = setInterval(() => this.ping(), PING_MS);
      this.fire("connect");
    };
    ws.onmessage = ({ data }) => {
      clearTimeout(this.pong);
      this.pong = undefined;
      if (typeof data !== "string" || data === "pong") return;
      const parsed = JSON.parse(data) as Message | Message[];
      for (const message of Array.isArray(parsed) ? parsed : [parsed]) this.receive(message);
    };
    ws.onclose = ({ code }) => {
      if (ws !== this.ws) return;
      if (FINAL_CODES.includes(code)) this.session = null;
      this.lost();
    };
  }

  private receive({ r, e, d }: Message): void {
    if (r !== undefined) {
      this.answers.get(r)?.(d);
      this.answers.delete(r);
    } else if (e) this.fire(e, d);
  }

  private ping(): void {
    if (this.pong) return;
    this.sendText("ping");
    this.pong = setTimeout(() => this.lost(), PONG_MS);
  }

  /** The connection is gone: try again, while there is a session to be in. */
  private lost(): void {
    this.drop();
    if (!this.session) return;
    const [first, most] = RETRY_MS;
    const wait = Math.min(first * 2 ** this.attempts++, most);
    this.retry = setTimeout(() => this.open(), wait * (0.5 + Math.random()));
  }

  private drop(): void {
    clearInterval(this.pinger);
    clearTimeout(this.pong);
    this.pong = undefined;
    const { ws } = this;
    this.ws = null;
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = null;
      ws.close();
    }
    if (!this.connected) return;
    this.connected = false;
    this.fire("disconnect");
  }
}

export const socket = new LiveSocket();
