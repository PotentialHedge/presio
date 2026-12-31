// presio.slide.setSteps: a plugin with steps of its own on the current slide
// (an animation's keyframes) claims the presenter's "next" and/or "previous",
// and gets them (a "slide.step" event) instead of the deck moving on. Claims
// are kept here, so the controller decides at once, without asking a frame.
// They're the current slide's: a slide change forgets them, and the plugin
// claims again for the new one.
//
// A claim can say where in its steps the slide is ("keyframe 2 of 4"), and
// presio.slide.setStepCounts how many steps each slide has, so the controller
// can show both before the presenter gets there.

import type { Conn, HostCore, MethodTable } from "./types";

export type StepDirection = "next" | "prev";

/** Steps taken on the current slide (0: none yet), of how many. */
export interface StepProgress {
  index: number;
  count: number;
}

interface Claim {
  next: boolean;
  prev: boolean;
  progress: StepProgress | null;
}

const isCount = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0;

function parseProgress(index: unknown, count: unknown): StepProgress | null {
  if (!isCount(count)) return null;
  return { index: isCount(index) ? Math.min(index, count) : 0, count };
}

export class Steps {
  private core: HostCore;
  // Latest claim last: it wins when several frames claim.
  private claims = new Map<Conn, Claim>();
  /** By frame: how many steps each slide has (slides without any left out). */
  private counts = new Map<Conn, Map<number, number>>();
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
        const claim: Claim = { next: p.next === true, prev: p.prev === true, progress: parseProgress(p.index, p.count) };
        const prev = this.claims.get(conn);
        if (
          prev && prev.next === claim.next && prev.prev === claim.prev &&
          prev.progress?.index === claim.progress?.index && prev.progress?.count === claim.progress?.count
        ) return null;
        this.claims.delete(conn);
        if (claim.next || claim.prev || claim.progress) this.claims.set(conn, claim);
        this.changed();
        return null;
      },
    },
    "slide.setStepCounts": {
      handler: (conn, p) => {
        const bySlide = new Map<number, number>();
        for (const entry of Array.isArray(p.counts) ? p.counts : []) {
          if (isCount(entry?.slide) && isCount(entry?.count)) bySlide.set(entry.slide, entry.count);
        }
        if (bySlide.size) this.counts.set(conn, bySlide);
        else if (!this.counts.delete(conn)) return null;
        this.changed();
        return null;
      },
    },
  };

  /** How many steps a slide has: the most any frame says. */
  count(slide: number): number {
    let most = 0;
    for (const bySlide of this.counts.values()) most = Math.max(most, bySlide.get(slide) ?? 0);
    return most;
  }

  /** Where the current slide is in its steps: as the latest claim has it,
   *  else (its media still loading) at the start of the ones counted. */
  progress(): StepProgress | null {
    for (const { progress } of [...this.claims.values()].reverse()) if (progress) return progress;
    const count = this.count(this.core.ctx.slide.current);
    return count ? { index: 0, count } : null;
  }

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
    const claimed = this.claims.delete(conn);
    const counted = this.counts.delete(conn);
    if (claimed || counted) this.changed();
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
