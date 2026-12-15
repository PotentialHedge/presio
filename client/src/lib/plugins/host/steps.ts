// presio.slide.setSteps: a plugin with steps of its own on the current slide
// (an animation's keyframes) claims the presenter's "next" and/or "previous",
// and gets them (a "slide.step" event) instead of the deck moving on. Claims
// are kept here, so the controller decides at once, without asking a frame.
// They're the current slide's: a slide change forgets them, and the plugin
// claims again for the new one.

import type { Conn, HostCore, MethodTable } from "./types";

export type StepDirection = "next" | "prev";

interface Claim {
  next: boolean;
  prev: boolean;
}

export class Steps {
  private core: HostCore;
  // Latest claim last: it wins when several frames claim.
  private claims = new Map<Conn, Claim>();
  private listeners = new Set<() => void>();
  /** Bumped on every change (for useSyncExternalStore). */
  revision = 0;

  constructor(core: HostCore) {
    this.core = core;
  }

  readonly methods: MethodTable = {
    "slide.setSteps": {
      handler: (conn, p) => {
        // Only the presenter's steps hold the deck — or, with no presenter,
        // this device's own (a handout). Ignore stale claims from a previous slide.
        if (this.core.ctx.role !== "presenter" && !this.core.ctx.session.solo) return null;
        if (typeof p.slide === "number" && p.slide !== this.core.ctx.slide.current) return null;
        const claim = { next: p.next === true, prev: p.prev === true };
        const prev = this.claims.get(conn);
        if (prev && prev.next === claim.next && prev.prev === claim.prev) return null;
        this.claims.delete(conn);
        if (claim.next || claim.prev) this.claims.set(conn, claim);
        this.changed();
        return null;
      },
    },
  };

  /** Whether a frame claims this direction on the current slide. */
  has(direction: StepDirection): boolean {
    for (const claim of this.claims.values()) if (claim[direction]) return true;
    return false;
  }

  /** Hand the presenter's next / previous to the frame claiming it, if any. */
  take(direction: StepDirection): boolean {
    const conns = [...this.claims.keys()].reverse();
    const conn = conns.find((c) => this.claims.get(c)![direction]);
    if (!conn) return false;
    this.core.emit(conn, "slide.step", { direction });
    return true;
  }

  /** The slide changed: claims were for the one before. */
  clear() {
    if (!this.claims.size) return;
    this.claims.clear();
    this.changed();
  }

  drop(conn: Conn) {
    if (this.claims.delete(conn)) this.changed();
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private changed() {
    this.revision++;
    for (const l of this.listeners) l();
  }
}
