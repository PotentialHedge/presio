// presio.slide.setCovers: a "slide" surface that draws over the page on some
// slides (media: a video or an animation where the PDF has a placeholder)
// says which. On those slides a new page waits for that frame to have drawn
// the slide too, so the page and what covers it appear together — not the
// placeholder for a moment first. Every other slide shows at once.
//
// A frame says it has switched with "slide.shown" (the runtime sends it
// one animation frame after the plugin handled the change). A frame that
// doesn't answer within the wait's limit is passed over: a slow plugin never
// holds up the deck.

import type { Conn, MethodTable } from "./types";

/** The longest a page waits for the frames covering it (ms). */
export const COVER_WAIT_MS = 150;

export class Covers {
  private covers = new Map<Conn, Set<number>>();
  /** The slide each covering frame last said it has drawn. */
  private shown = new Map<Conn, number>();
  private waiters = new Set<() => void>();

  readonly methods: MethodTable = {
    "slide.setCovers": {
      handler: (conn, p) => {
        if (conn.surface !== "slide") return null;
        const slides = Array.isArray(p.slides) ? p.slides.filter((n): n is number => Number.isInteger(n) && n >= 1) : [];
        if (slides.length) this.covers.set(conn, new Set(slides));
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

  /** Frames covering this slide that haven't drawn it yet. */
  private pending(slide: number): Conn[] {
    const out: Conn[] = [];
    for (const [conn, slides] of this.covers) {
      if (slides.has(slide) && this.shown.get(conn) !== slide) out.push(conn);
    }
    return out;
  }

  /**
   * Resolves once every frame covering `slide` has drawn it, or after
   * `timeoutMs`; null when nothing covers it (show the page at once).
   */
  ready(slide: number, timeoutMs = COVER_WAIT_MS): Promise<void> | null {
    if (!this.pending(slide).length) return null;
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.waiters.delete(waiter);
        resolve();
      };
      const waiter = () => {
        if (!this.pending(slide).length) done();
      };
      const timer = setTimeout(done, timeoutMs);
      this.waiters.add(waiter);
    });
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
