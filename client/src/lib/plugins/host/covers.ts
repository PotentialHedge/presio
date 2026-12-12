// presio.slide.setCovers: a "slide" surface that draws over parts of the page
// on some slides (media: a video or an animation where the PDF has a
// placeholder) says where. A slide change shows the new page at once, but
// with those parts masked in the page's background colour until the frame
// has drawn the new slide over them — so the placeholder never shows on its
// own for a moment, and nothing waits on another process to change slide.
//
// A frame says it has switched with "slide.shown" (the runtime sends it one
// animation frame after the plugin handled the change, just before that
// frame paints). One that doesn't answer in time is passed over: the mask
// comes off and the PDF's placeholder shows, as it would with no plugin.

import { parseRect, type Conn, type MethodTable, type SlidePage } from "./types";

/** The longest a covered part stays masked (ms). */
export const COVER_MASK_MS = 400;

/** What masks a new page until the plugins covering it have drawn it. */
export interface PageCover {
  /** Page fractions. */
  rects: SlidePage[];
  /** Settles once they have (or after COVER_MASK_MS). */
  drawn: Promise<void>;
}

export class Covers {
  /** By frame: the parts of each slide it covers. */
  private covers = new Map<Conn, Map<number, SlidePage[]>>();
  /** The slide each covering frame last said it has drawn. */
  private shown = new Map<Conn, number>();
  private waiters = new Set<() => void>();

  readonly methods: MethodTable = {
    "slide.setCovers": {
      handler: (conn, p) => {
        if (conn.surface !== "slide") return null;
        const bySlide = new Map<number, SlidePage[]>();
        for (const c of Array.isArray(p.covers) ? p.covers : []) {
          if (typeof c !== "object" || c === null) continue;
          const slide = (c as { slide?: unknown }).slide;
          const rect = parseRect(c as Record<string, unknown>);
          if (typeof slide !== "number" || !Number.isInteger(slide) || slide < 1 || !rect) continue;
          bySlide.set(slide, [...(bySlide.get(slide) ?? []), rect]);
        }
        if (bySlide.size) this.covers.set(conn, bySlide);
        else this.covers.delete(conn);
        this.check();
        return null;
      },
    },
    "slide.shown": {
      handler: (conn, p) => {
        if (typeof p.current === "number") this.shown.set(conn, p.current);
        this.check();
        return null;
      },
    },
  };

  /** What frames covering this slide, that haven't drawn it yet, cover. */
  private pending(slide: number): SlidePage[] {
    const out: SlidePage[] = [];
    for (const [conn, bySlide] of this.covers) {
      const rects = bySlide.get(slide);
      if (rects && this.shown.get(conn) !== slide) out.push(...rects);
    }
    return out;
  }

  /** The mask for a new page of `slide`; null when nothing waits to cover it. */
  cover(slide: number): PageCover | null {
    const rects = this.pending(slide);
    if (!rects.length) return null;
    const drawn = new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.waiters.delete(waiter);
        resolve();
      };
      const waiter = () => {
        if (!this.pending(slide).length) done();
      };
      const timer = setTimeout(done, COVER_MASK_MS);
      this.waiters.add(waiter);
    });
    return { rects, drawn };
  }

  drop(conn: Conn) {
    this.covers.delete(conn);
    this.shown.delete(conn);
    this.check();
  }

  private check() {
    for (const waiter of [...this.waiters]) waiter();
  }
}
