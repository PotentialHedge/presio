import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import http from "http";
import { WebSocket } from "ws";
import type { Db } from "./local/sqlClient.js";
import { NodeLive } from "./live/node.js";
import { FakeDb } from "./test/fakeDb.js";

let server: http.Server;
let live: NodeLive;
let fake: FakeDb;
let url: string;
const clients: Window[] = [];

const SESSION = {
  id: "SESS01",
  controller_token: "ctrl-tok",
  total_slides: 12,
  current_slide: 1,
  note_prefix: "note:",
};

/** A window's end of the connection. */
class Window {
  private ws = new WebSocket(`${url}/api/live/${SESSION.id}`);
  private listeners = new Map<string, ((data: unknown) => void)[]>();
  constructor() {
    this.ws.on("message", (raw) => {
      const { e, d } = JSON.parse(raw.toString());
      const waiting = this.listeners.get(e) ?? [];
      this.listeners.delete(e);
      for (const l of waiting) l(d);
    });
  }
  once(event: string, listener: (data: unknown) => void) {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
  }
  emit(event: string, data?: unknown) {
    const text = JSON.stringify({ e: event, d: data });
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(text);
    else this.ws.once("open", () => this.ws.send(text));
  }
  disconnect() {
    this.ws.close();
  }
}

beforeAll(async () => {
  server = http.createServer();
  fake = new FakeDb([SESSION]);
  // The rooms read `fake.rows` live, so reseeding in beforeEach is reflected.
  live = new NodeLive(fake as unknown as Db);
  live.attach(server);
  await new Promise<void>((r) => server.listen(0, r));
  const addr = server.address();
  if (addr && typeof addr === "object") url = `ws://localhost:${addr.port}`;
});

afterAll(() => {
  server.close();
});

beforeEach(async () => {
  // Reset session state between tests.
  await live.end(SESSION.id);
  fake.rows = [{ ...SESSION }];
});

afterEach(() => {
  while (clients.length) clients.pop()?.disconnect();
});

function connect(): Window {
  const s = new Window();
  clients.push(s);
  return s;
}

function once<T = unknown>(s: Window, event: string): Promise<T> {
  return new Promise((resolve) => s.once(event, resolve as (data: unknown) => void));
}

// Join and resolve with the granted session_state.
function join(s: Window, role: string, token?: string): Promise<{ role: string }> {
  const p = once<{ role: string }>(s, "session_state");
  s.emit("join_session", { role, token });
  return p;
}

// Resolve true if `event` does NOT fire within `ms` (i.e. the action was ignored).
function notReceived(s: Window, event: string, ms = 150): Promise<boolean> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(true), ms);
    s.once(event, () => {
      clearTimeout(t);
      resolve(false);
    });
  });
}

describe("join_session", () => {
  it("grants the controller role only with the correct token", async () => {
    const c = connect();
    const state = await join(c, "controller", "ctrl-tok");
    expect(state.role).toBe("controller");
  });

  it("downgrades a controller with a bad token to viewer", async () => {
    const c = connect();
    const state = await join(c, "controller", "wrong");
    expect(state.role).toBe("viewer");
  });
});

describe("slide_change authorization", () => {
  it("broadcasts a controller's valid slide change to viewers", async () => {
    const ctrl = connect();
    const viewer = connect();
    await join(ctrl, "controller", "ctrl-tok");
    await join(viewer, "viewer");

    const got = once<{ slideNumber: number }>(viewer, "slide_update");
    ctrl.emit("slide_change", { slideNumber: 5 });
    expect((await got).slideNumber).toBe(5);
  });

  it("ignores slide changes from a non-controller", async () => {
    const ctrl = connect();
    const viewer = connect();
    await join(ctrl, "controller", "ctrl-tok");
    await join(viewer, "viewer");

    const ignored = notReceived(ctrl, "slide_update");
    viewer.emit("slide_change", { slideNumber: 7 });
    expect(await ignored).toBe(true);
  });

  it("ignores out-of-range slide numbers", async () => {
    const ctrl = connect();
    await join(ctrl, "controller", "ctrl-tok");

    const ignored = notReceived(ctrl, "slide_update");
    ctrl.emit("slide_change", { slideNumber: 999 }); // > total_slides (12)
    expect(await ignored).toBe(true);
  });
});
