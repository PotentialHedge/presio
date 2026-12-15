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

/** The longest a covered part stays masked, and its frame out of sight
 *  (ms): an animation reached before it has loaded can take this long. */
export const COVER_MASK_MS = 600;

/** How long a slide change waits for a pre-built covering frame to swap
 *  atomically before hiding the frame and masking the PDF placeholder.
 *  Pre-built slides respond over MessagePort in ~2–4 ms, so both PDF and
 *  animation flip in one frame with zero blank-mask flash. */
export const ATOMIC_SWAP_MS = 48;

/** What masks a new page until the plugins covering it have drawn it. */
export interface PageCover {
  /** Page fractions. */
  rects: SlidePage[];
  /** Settles once they have (or after COVER_MASK_MS). */
  drawn: Promise<void>;
  /** Wait up to this many ms for `drawn` before painting the new PDF canvas
   *  so pre-built media swaps atomically with no flash. */
  atomicMs?: number;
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
        else {
          this.covers.delete(conn);
          this.release(conn);
        }
        this.check();
        return null;
      },
    },
    "slide.shown": {
      handler: (conn, p) => {
        if (typeof p.current === "number") this.shown.set(conn, p.current);
        if (this.held.get(conn)?.slide === p.current) this.release(conn);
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

  /** By frame: the slide it's kept out of sight until it has drawn. */
  private held = new Map<Conn, { slide: number; timer: ReturnType<typeof setTimeout> }>();

  /** Keep frames that haven't drawn `slide` out of sight until they have
   *  (COVER_MASK_MS at most): whatever they still show is another slide's,
   *  over a page that has already changed. */
  private hold(slide: number) {
    for (const conn of this.covers.keys()) {
      const was = this.held.get(conn);
      if (was) clearTimeout(was.timer);
      if (this.shown.get(conn) === slide) {
        if (was) this.release(conn);
        continue;
      }
      const timer = setTimeout(() => this.release(conn), COVER_MASK_MS);
      this.held.set(conn, { slide, timer });
      if (!was) conn.onHeld?.(true);
    }
  }

  private release(conn: Conn) {
    const was = this.held.get(conn);
    if (!was) return;
    clearTimeout(was.timer);
    this.held.delete(conn);
    conn.onHeld?.(false);
  }

  /** The mask for a new page of `slide`; null when nothing waits to cover it. */
  cover(slide: number): PageCover | null {
    const rects = this.pending(slide);
    if (!rects.length) {
      this.hold(slide);
      return null;
    }
    let settled = false;
    let holdTimer: ReturnType<typeof setTimeout> | undefined;
    const drawn = new Promise<void>((resolve) => {
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearTimeout(holdTimer);
        this.waiters.delete(waiter);
        resolve();
      };
      const waiter = () => {
        if (!this.pending(slide).length) done();
      };
      const timer = setTimeout(done, COVER_MASK_MS);
      // Keep the covering frame visible during the short atomic-swap window
      // so consecutive media slides (e.g. 36 -> 37) cross-swap directly with
      // zero blank-frame flash. If the new slide isn't pre-built and takes
      // longer, fall back to hiding the frame + masking the placeholder.
      holdTimer = setTimeout(() => {
        if (!settled) this.hold(slide);
      }, ATOMIC_SWAP_MS);
      this.waiters.add(waiter);
    });
    return { rects, drawn, atomicMs: ATOMIC_SWAP_MS };
  }

  drop(conn: Conn) {
    this.release(conn);
    this.covers.delete(conn);
    this.shown.delete(conn);
    this.check();
  }

  private check() {
    for (const waiter of [...this.waiters]) waiter();
  }
}
