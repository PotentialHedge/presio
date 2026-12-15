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
//
// A cover can bring an image of what the frame will show there first (an
// animation's opening frame): the mask shows that rather than a blank, so
// the switch to the frame itself shows nothing at all. Images are decoded
// as they arrive, so a mask can draw one in the frame the page changes in.

import { parseRect, type Conn, type MethodTable, type SlidePage } from "./types";

/** The longest a covered part stays masked, and its frame out of sight
 *  (ms): an animation reached before it has loaded can take this long. */
export const COVER_MASK_MS = 600;

/** A covered part of a page (page fractions), with what to show there
 *  meanwhile when the frame said (decoded; else the page's colour). */
export interface CoverRect extends SlidePage {
  image?: ImageBitmap;
}

/** What masks a new page until the plugins covering it have drawn it. */
export interface PageCover {
  rects: CoverRect[];
  /** Settles once they have (or after COVER_MASK_MS). */
  drawn: Promise<void>;
}

export class Covers {
  /** By frame: the parts of each slide it covers. */
  private covers = new Map<Conn, Map<number, (SlidePage & { image?: string })[]>>();
  /** Cover images by URL, decoded (null while decoding or if it failed). */
  private images = new Map<string, ImageBitmap | null>();
  /** The slide each covering frame last said it has drawn. */
  private shown = new Map<Conn, number>();
  private waiters = new Set<() => void>();

  readonly methods: MethodTable = {
    "slide.setCovers": {
      handler: (conn, p) => {
        if (conn.surface !== "slide") return null;
        const bySlide = new Map<number, (SlidePage & { image?: string })[]>();
        for (const c of Array.isArray(p.covers) ? p.covers : []) {
          if (typeof c !== "object" || c === null) continue;
          const slide = (c as { slide?: unknown }).slide;
          const rect = parseRect(c as Record<string, unknown>);
          if (typeof slide !== "number" || !Number.isInteger(slide) || slide < 1 || !rect) continue;
          const image = (c as { image?: unknown }).image;
          const entry = typeof image === "string" && image.startsWith("data:image/") ? { ...rect, image } : rect;
          bySlide.set(slide, [...(bySlide.get(slide) ?? []), entry]);
        }
        if (bySlide.size) this.covers.set(conn, bySlide);
        else {
          this.covers.delete(conn);
          this.release(conn);
        }
        this.syncImages();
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
  private pending(slide: number): CoverRect[] {
    const out: CoverRect[] = [];
    for (const [conn, bySlide] of this.covers) {
      const rects = bySlide.get(slide);
      if (!rects || this.shown.get(conn) === slide) continue;
      for (const { image, ...rect } of rects) {
        const decoded = image ? this.images.get(image) : null;
        out.push(decoded ? { ...rect, image: decoded } : rect);
      }
    }
    return out;
  }

  /** Decode the images covers name now, and let go of ones none does. */
  private syncImages() {
    const wanted = new Set<string>();
    for (const bySlide of this.covers.values())
      for (const rects of bySlide.values()) for (const r of rects) if (r.image) wanted.add(r.image);
    for (const [url, bitmap] of this.images) {
      if (wanted.has(url)) continue;
      bitmap?.close();
      this.images.delete(url);
    }
    for (const url of wanted) {
      if (this.images.has(url)) continue;
      this.images.set(url, null);
      const img = new Image();
      img.src = url;
      void img
        .decode()
        .then(() => createImageBitmap(img))
        .then(
          (bitmap) => {
            if (this.images.has(url)) this.images.set(url, bitmap);
            else bitmap.close();
          },
          () => {},
        );
    }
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
    this.hold(slide);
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
    this.release(conn);
    this.covers.delete(conn);
    this.syncImages();
    this.shown.delete(conn);
    this.check();
  }

  private check() {
    for (const waiter of [...this.waiters]) waiter();
  }
}
