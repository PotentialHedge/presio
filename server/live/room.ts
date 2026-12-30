// One live session: who is connected, who controls it, and where the deck is.
// Plugins, their audience's input and their histories are in the modules beside
// this one, which add their events to the same table.

import { safeEqual } from "../auth.js";
import { clampSlide } from "../lib/hostedDeck.js";
import { deckUrl } from "../lib/deckFiles.js";
import { asRecord, isValidSlideNumber, isValidTotalSlides, parseSlideZoom } from "../validation.js";
import { audienceEvents, type AudienceRoom } from "./audience.js";
import { historyEvents } from "./history.js";
import { HistoryError, HistoryStore } from "./historyStore.js";
import { pluginEvents, type PluginRoom } from "./plugins.js";
import { CLOSE_ENDED, CLOSE_NOT_FOUND, CLOSE_SLOW, CLOSE_TRY_AGAIN, type Conn, type DeckChange, type RoomHost } from "./types.js";

/** Handles one event. `reply` answers the sender, when it asked for an answer. */
export type Handler = (conn: Conn, data: unknown, reply: (data: unknown) => void) => void | Promise<void>;
export type Events = Record<string, Handler>;

// A viewer that can't keep up: beyond the first, messages that go stale (the laser)
// are skipped for it; beyond the second it is let go, to rejoin with what is current.
const BACKED_UP_BYTES = 2 * 1024 * 1024;
const TOO_FAR_BEHIND_BYTES = 8 * 1024 * 1024;

// Sending to everyone costs a send each, and a stroke being drawn is 60 messages a
// second. In a big room, what plugins send in this long goes out as one; 500
// viewers fell seconds behind without it.
const BIG_ROOM = 50;
const GATHER_MS = 50;

// What the audience may send, and how often anyone may ask to join: enough for a
// human tapping buttons and for a network that comes and goes, not for flooding the
// presenter. The controller isn't limited: it proved its token, and scrubbing
// through slides or drawing is a lot of messages.
const LIMITS = {
  join: { burst: 20, perSecond: 1 },
  audience: { burst: 20, perSecond: 5 },
};

interface Outgoing {
  text: string;
  volatile?: boolean;
  except?: Conn;
}

interface Deck {
  controllerToken: string;
  filename: string;
  slide: number;
  totalSlides: number;
  /** Null for a URL-backed deck, which windows know the address of. */
  pdfUrl: string | null;
}

export class Room {
  readonly history = new HistoryStore();
  private readonly plugins: PluginRoom;
  private readonly audience: AudienceRoom;
  private readonly events: Events;

  /** Null until loaded, and when there is no such live session. */
  private deck: Deck | null = null;
  private loading: Promise<void> | null = null;
  private blanked = false;
  private buckets = new WeakMap<Conn, Partial<Record<keyof typeof LIMITS, { tokens: number; at: number }>>>();
  /** Bytes a connection may be behind for the state it was sent on joining. */
  private allowance = new WeakMap<Conn, number>();

  constructor(readonly host: RoomHost) {
    this.history.setBucket(host.files);
    this.plugins = pluginEvents(this);
    this.audience = audienceEvents(this, this.plugins);
    this.events = { ...this.sessionEvents(), ...this.plugins.events, ...this.audience.events, ...historyEvents(this) };
  }

  /** Whether it has turned out to be a live session. */
  get exists(): boolean {
    return this.deck !== null;
  }

  // --- For the modules ---

  get controller(): Conn | undefined {
    for (const conn of this.host.conns().values()) if (conn.data.role === "controller") return conn;
    return undefined;
  }

  send(conn: Conn, event: string, data?: unknown, options?: { volatile?: boolean }): void {
    this.deliver(conn, JSON.stringify({ e: event, d: data }), options);
  }

  /** To everyone who has joined, but `except`. With `gather`, a big room may get it
   *  a moment later, together with others; the order stays. */
  broadcast(event: string, data?: unknown, options: { volatile?: boolean; except?: Conn; gather?: boolean } = {}): void {
    this.outgoing.push({ text: JSON.stringify({ e: event, d: data }), volatile: options.volatile, except: options.except });
    if (!options.gather || this.host.conns().size <= BIG_ROOM) this.flush();
    else this.flushing ??= setTimeout(() => this.flush(), GATHER_MS);
  }

  private outgoing: Outgoing[] = [];
  private flushing: ReturnType<typeof setTimeout> | undefined;

  private flush(): void {
    clearTimeout(this.flushing);
    this.flushing = undefined;
    const messages = this.outgoing;
    if (!messages.length) return;
    this.outgoing = [];
    const pack = (list: Outgoing[]) => (list.length === 1 ? list[0].text : `[${list.map((m) => m.text).join()}]`);
    const all = pack(messages);
    const lasting = messages.filter((m) => !m.volatile);
    const excepted = new Set(messages.map((m) => m.except));
    for (const conn of this.host.conns().values()) {
      if (!conn.data.role) continue;
      const behind = conn.buffered > BACKED_UP_BYTES;
      if (!excepted.has(conn) && (!behind || lasting.length === messages.length)) this.deliver(conn, all);
      else {
        const list = (behind ? lasting : messages).filter((m) => m.except !== conn);
        if (list.length) this.deliver(conn, pack(list));
      }
    }
  }

  /** Whether `conn` may do one more of these now. */
  allow(conn: Conn, kind: keyof typeof LIMITS): boolean {
    const { burst, perSecond } = LIMITS[kind];
    const buckets = this.buckets.get(conn) ?? {};
    this.buckets.set(conn, buckets);
    const now = Date.now();
    const bucket = (buckets[kind] ??= { tokens: burst, at: now });
    bucket.tokens = Math.min(burst, bucket.tokens + ((now - bucket.at) / 1000) * perSecond);
    bucket.at = now;
    if (bucket.tokens < 1) return false;
    bucket.tokens -= 1;
    return true;
  }

  /** Wraps a handler so that it only runs for the controller. */
  controllerOnly =
    (handler: Handler): Handler =>
    (conn, data, reply) => {
      if (conn.data.role === "controller") return handler(conn, data, reply);
    };

  private deliver(conn: Conn, text: string, options?: { volatile?: boolean }): void {
    const behind = conn.buffered;
    const allowed = this.allowance.get(conn) ?? 0;
    if (behind < BACKED_UP_BYTES) this.allowance.delete(conn);
    if (behind > TOO_FAR_BEHIND_BYTES + allowed) return conn.close(CLOSE_SLOW, "Too far behind");
    if (options?.volatile && behind > BACKED_UP_BYTES) return;
    conn.send(text);
  }

  // --- From the host ---

  /** A message from `conn`. */
  async receive(conn: Conn, text: string): Promise<void> {
    let message: Record<string, unknown>;
    try {
      message = asRecord(JSON.parse(text));
    } catch {
      return;
    }
    if (!this.deck) {
      try {
        await this.load();
      } catch (err) {
        console.error(`Session ${this.host.sessionId}: couldn't load:`, err);
        conn.close(CLOSE_TRY_AGAIN, "Try again");
        return;
      }
    }
    if (!this.deck) {
      this.send(conn, "error", { message: "Session not found" });
      conn.close(CLOSE_NOT_FOUND, "Session not found");
      return;
    }
    const { e, d, id } = message;
    const handler = typeof e === "string" && Object.hasOwn(this.events, e) ? this.events[e] : undefined;
    // Nothing but joining comes before joining.
    if (!handler || (!conn.data.role && e !== "join_session")) return;
    const reply = (data: unknown) => {
      if (typeof id !== "number") return;
      // What it just caused comes before the answer.
      if (conn.data.role === "controller") this.flush();
      this.deliver(conn, JSON.stringify({ r: id, d: data }));
    };
    try {
      await handler(conn, d, reply);
    } catch (err) {
      console.error(`Session ${this.host.sessionId}: ${String(e)} failed:`, err);
      reply({ error: "Something went wrong" });
    }
  }

  /** `conn` is gone. */
  left(conn: Conn): void {
    if (conn.data.role === "viewer") this.plugins.setRunning(conn, []);
  }

  private load(): Promise<void> {
    return (this.loading ??= this.read().finally(() => {
      this.loading = null;
    }));
  }

  private async read(): Promise<void> {
    const { sessionId, db, store } = this.host;
    const { data: rows, error } = await db
      .from("sessions")
      .select("controller_token, filename, current_slide, total_slides, pdf_path, local")
      .eq("id", sessionId)
      .neq("status", "expired");
    if (error) throw new Error(error.message);
    const row = rows[0];
    if (!row) return;
    for (const [, value] of store.list("blanked")) this.blanked = value === true;
    this.plugins.restore();
    this.audience.restore();
    this.deck = {
      controllerToken: row.controller_token,
      filename: row.filename,
      slide: row.current_slide,
      totalSlides: row.total_slides,
      pdfUrl: row.pdf_path && !row.local ? deckUrl(db, row.pdf_path) : null,
    };
  }

  // --- From the routes (see Live) ---

  async deckUpdated(change: DeckChange): Promise<void> {
    if (this.deck) {
      Object.assign(this.deck, { filename: change.filename, totalSlides: change.totalSlides, slide: clampSlide(this.deck.slide, change.totalSlides) });
      if (change.pdfUrl) this.deck.pdfUrl = change.pdfUrl;
    } else {
      await this.load();
    }
    this.plugins.forgetDeck();
    this.broadcast("deck_updated", change);
  }

  deckMoved(pdfUrl: string): void {
    if (this.deck) this.deck.pdfUrl = pdfUrl;
    this.broadcast("deck_moved", { pdfUrl });
  }

  /** Tells everyone, and forgets everything: the presentation is over. */
  async end(): Promise<void> {
    this.flush();
    const text = JSON.stringify({ e: "session_ended" });
    for (const conn of [...this.host.conns().values()]) {
      conn.send(text);
      conn.close(CLOSE_ENDED, "The presentation has ended");
    }
    this.deck = null;
    this.audience.stop();
    this.host.store.clear();
    await this.history.drop(this.host.sessionId);
  }

  async putBlob(sha: string, bytes: Uint8Array): Promise<{ ok: true } | { error: string }> {
    try {
      await this.history.putBlob(this.host.sessionId, sha, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
      return { ok: true };
    } catch (err) {
      if (err instanceof HistoryError) return { error: err.message };
      throw err;
    }
  }

  getBlob(sha: string): Promise<Uint8Array | null> {
    return this.history.getBlob(this.host.sessionId, sha);
  }

  // --- Joining, and moving through the deck ---

  private sessionEvents(): Events {
    return {
      join_session: (conn, data) => {
        const deck = this.deck;
        if (!deck || !this.allow(conn, "join")) return;
        const { role, token } = asRecord(data);
        const controls = role === "controller" && typeof token === "string" && safeEqual(token, deck.controllerToken);
        if (controls) {
          // The last to join has control. Tell the window that loses it (say, the
          // controller opened in a second tab), so it becomes a viewer instead of
          // silently stopping to work.
          const previous = this.controller;
          if (previous && previous !== conn) {
            previous.data = { role: "viewer" };
            previous.save();
            this.send(previous, "controller_replaced");
          }
          this.plugins.setRunning(conn, []);
        }
        // The state it gets below has these already.
        this.flush();
        conn.data = { ...conn.data, role: controls ? "controller" : "viewer" };
        conn.save();

        this.send(conn, "session_state", {
          currentSlide: deck.slide,
          totalSlides: deck.totalSlides,
          role: conn.data.role,
          zoom: this.controller?.data.zoom ?? null,
          filename: deck.filename,
          // Whoever reconnects may have missed a new version.
          ...(deck.pdfUrl ? { pdfUrl: deck.pdfUrl } : {}),
        });
        if (this.blanked) this.send(conn, "blank_update", { blanked: true });
        const state = JSON.stringify({ e: "plugins_state", d: this.plugins.state() });
        this.allowance.set(conn, state.length);
        this.deliver(conn, state);
        // The controller starts from who is running which plugin (presio.viewers).
        if (controls) this.send(conn, "plugin_viewers", { viewers: this.plugins.running() });
      },

      slide_change: this.controllerOnly((_conn, data) => {
        const { slideNumber } = asRecord(data);
        if (!this.deck || !isValidSlideNumber(slideNumber, this.deck.totalSlides)) return;
        this.deck.slide = slideNumber as number;
        this.broadcast("slide_update", { slideNumber });
        this.saveRow({ current_slide: slideNumber });
      }),

      sync_all: this.controllerOnly(() => this.broadcast("sync_all")),

      // The controller counts the pages of the PDF it actually loaded. One that is
      // hosted elsewhere may have been republished with a different number.
      total_slides_change: this.controllerOnly((_conn, data) => {
        const { totalSlides } = asRecord(data);
        if (!this.deck || !isValidTotalSlides(totalSlides)) return;
        this.deck.totalSlides = totalSlides;
        this.deck.slide = clampSlide(this.deck.slide, totalSlides);
        this.broadcast("total_slides_update", { totalSlides });
        this.saveRow({ total_slides: totalSlides, current_slide: this.deck.slide });
      }),

      blank_toggle: this.controllerOnly(() => {
        this.blanked = !this.blanked;
        this.host.store.put("blanked", this.blanked);
        this.broadcast("blank_update", { blanked: this.blanked });
      }),

      // Sent to everyone else: the controller already shows it. The page limits
      // these to a few a second, and always sends where the gesture ends.
      zoom_change: this.controllerOnly((conn, data) => {
        const zoom = parseSlideZoom(data);
        if (!zoom) return;
        conn.data.zoom = zoom.scale > 1 ? zoom : undefined;
        conn.save();
        this.broadcast("zoom_update", zoom, { except: conn, gather: true });
      }),
    };
  }

  private unsaved: Record<string, unknown> | null = null;
  private saving = false;

  /** Keeps the session's row in step. Changes made during a write go together in
   *  the next one, so the row always ends on the newest. */
  private saveRow(change: Record<string, unknown>): void {
    this.unsaved = { ...this.unsaved, ...change };
    if (this.saving) return;
    this.saving = true;
    void (async () => {
      while (this.unsaved) {
        const row = this.unsaved;
        this.unsaved = null;
        let update = this.host.db.from("sessions").update(row).eq("id", this.host.sessionId);
        // A shorter deck may be on its way in: never point past its end.
        if (!("total_slides" in row)) update = update.gt("total_slides", (row.current_slide as number) - 1);
        const { error } = await update;
        if (error) console.warn(`Session ${this.host.sessionId}: couldn't store its position:`, error.message);
      }
    })().finally(() => {
      this.saving = false;
    });
  }
}
