import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";

// Renders a document's pages for the views that show them, one at a time and
// most wanted first, and keeps what it rendered so a slide that comes up
// again — or one rendered ahead — shows at once.
//
// What goes first: the slide on screen, then what is on screen at a
// thumbnail's size, then the slides either side of the one shown (rendered
// ahead, at its size), then small stills of every page (background). A render
// running for something less wanted than a new request is cancelled and
// queued again, so a slide never waits behind a prefetch.
//
// Stills are what a view shows while a page's full render is on its way:
// pdf.js spends most of a page's time decoding its images, whatever the size
// it draws at, so a still is no quicker to make than the full render — it pays
// off by being made before it is needed. Flipping through slides faster than
// SETTLE_MS shows stills only; the full render starts once the view stops.

export interface RenderOptions {
  // Fixed scale multiplier (used for thumbnails / previews).
  scale?: number;
  // Desired output width in device pixels. When set, the scale is derived so
  // the canvas matches the display resolution and stays crisp. Takes
  // precedence over `scale`.
  targetWidth?: number;
  // With targetWidth: the height of the box the page is shown in, device
  // pixels. The page is fitted inside both, the way object-fit: contain shows
  // it, so a letterboxed slide's canvas is drawn 1:1 instead of shrunk.
  targetHeight?: number;
}

// Cap the rendered canvas width (device pixels). The viewer is often the whole
// point — a projector or a 5K panel — so this has to clear those: a 5K display
// is 5120 device px, and a 4K one at DPR 2 asks for 7680. At 16:9 that is
// ~38 Mpx, well inside every desktop browser's canvas area limit. Small-screen
// devices never come near it (an iPad Pro is 2732 device px wide), so the
// tighter limits on mobile Safari are not in play.
const MAX_CANVAS_WIDTH = 8192;

/** A still's width, device pixels: a thumbnail tile's, and a placeholder's. */
export const STILL_WIDTH = 480;

// Bound on the full-size renders kept, by area: enough to hold the slide shown
// and a comfortable working neighborhood on HiDPI/4K/5K displays (plus the
// presenter's next-slide card) so stepping back never evicts and re-renders
// heavy pages. Tighter on touch/mobile devices where memory is scarcer.
const CACHE_MAX_PIXELS =
  typeof navigator !== "undefined" && /iPhone|iPad|iPod|Android/i.test(navigator.userAgent)
    ? 48_000_000
    : 96_000_000;

// Bound on the stills kept. A 16:9 still is ~0.13 Mpx, so this holds every
// page of a deck of a few hundred; past that the ones furthest from the slide
// shown go (and are made again when wanted).
const STILLS_MAX_PIXELS = 24_000_000;

/** A view whose page changes faster than this is being flipped through. */
const SETTLE_MS = 150;

/** Pages pdf.js keeps decoded (images, operator lists) around the slide shown;
 *  the rest are let go once rendered, or the worker holds every page seen. */
const KEEP_BEHIND = 2;
const KEEP_AHEAD = 3;

const Priority = {
  Visible: 0,
  VisibleStill: 1,
  Ahead: 2,
  Background: 3,
} as const;
type Priority = (typeof Priority)[keyof typeof Priority];

interface Waiter {
  resolve: (canvas: HTMLCanvasElement) => void;
  reject: (err: unknown) => void;
}

interface Job {
  key: string;
  page: number;
  scale: number;
  width: number;
  height: number;
  still: boolean;
  priority: Priority;
  seq: number;
  waiters: Set<Waiter>;
  task?: RenderTask;
  /** Cancelled to make way for something wanted more: queue it again. */
  preempted?: boolean;
}

interface Size {
  width: number;
  height: number;
}

const stillKey = (page: number) => `${page}@still`;

class Cancelled extends Error {
  constructor() {
    super("Render no longer wanted");
    this.name = "RenderCancelled";
  }
}

export function isCancelled(err: unknown): boolean {
  return err instanceof Cancelled || (err instanceof Error && err.name === "RenderingCancelledException");
}

export class SlideRenderer {
  readonly pdf: PDFDocumentProxy;
  private readonly painted: () => void;
  private disposed = false;

  /** Each page's size at scale 1, once read. */
  private readonly base = new Map<number, Size>();
  /** Cached background color per page (sampled once offscreen, avoiding
   *  synchronous GPU readback on the display canvas during slide switches). */
  private readonly bgColors = new Map<number, string>();
  /** Full-size renders, least recently used first. */
  private readonly cache = new Map<string, HTMLCanvasElement>();
  private cachePixels = 0;
  private readonly stills = new Map<number, HTMLCanvasElement>();
  private stillsPixels = 0;

  private readonly jobs = new Map<string, Job>();
  private running: Job | null = null;
  private seq = 0;
  /** The slide the main view shows: what's kept decoded and stilled first. */
  private focus = 1;
  /** Pages rendered since they were last let go (see KEEP_*). */
  private readonly decoded = new Set<number>();
  /** Background stills begin once a slide view (one that sets the focus)
   *  has had something painted: a page of thumbnails alone (the checker)
   *  has no use for them. */
  private led = false;
  private backgroundStarted = false;

  constructor(pdf: PDFDocumentProxy, painted: () => void) {
    this.pdf = pdf;
    this.painted = painted;
  }

  dispose() {
    this.disposed = true;
    this.running?.task?.cancel();
    for (const job of this.jobs.values()) for (const w of job.waiters) w.reject(new Cancelled());
    this.jobs.clear();
    for (const c of this.cache.values()) c.width = c.height = 0;
    for (const c of this.stills.values()) c.width = c.height = 0;
    this.cache.clear();
    this.stills.clear();
    this.bgColors.clear();
    this.cachePixels = this.stillsPixels = 0;
  }

  // --- Sizes ---

  async baseSize(page: number): Promise<Size> {
    let size = this.base.get(page);
    if (!size) {
      const vp = (await this.pdf.getPage(page)).getViewport({ scale: 1 });
      size = { width: vp.width, height: vp.height };
      this.base.set(page, size);
    }
    return size;
  }

  baseSizeNow(page: number): Size | undefined {
    return this.base.get(page);
  }

  /** The scale and canvas size a full render for these options draws at. */
  static fit(base: Size, opts: RenderOptions): { scale: number; width: number; height: number } {
    let scale: number;
    if (opts.targetWidth) {
      // Exactly the displayed size, not rounded up to a coarser step: any
      // overshoot gets resampled down on screen, and that resampling is what
      // blurs text. Resize churn is held off by the callers' own thresholds.
      scale = Math.min(opts.targetWidth, MAX_CANVAS_WIDTH) / base.width;
      if (opts.targetHeight) scale = Math.min(scale, opts.targetHeight / base.height);
    } else {
      scale = opts.scale ?? 2;
    }
    scale = Math.max(0.25, scale);
    return { scale, width: Math.round(base.width * scale), height: Math.round(base.height * scale) };
  }

  // --- What's already there ---

  cached(page: number, width: number, height: number): HTMLCanvasElement | undefined {
    const key = `${page}@${width}x${height}`;
    const hit = this.cache.get(key);
    if (hit) {
      this.cache.delete(key);
      this.cache.set(key, hit);
    }
    return hit;
  }

  still(page: number): HTMLCanvasElement | undefined {
    return this.stills.get(page);
  }

  /** Background colour of `page` (top-left pixel), cached after first sample. */
  bgColor(page: number, source: HTMLCanvasElement): string | null {
    let color = this.bgColors.get(page);
    if (color !== undefined) return color;
    if (!source.width || !source.height) return null;
    try {
      const tiny = document.createElement("canvas");
      tiny.width = 1;
      tiny.height = 1;
      const ctx = tiny.getContext("2d", { willReadFrequently: true });
      if (!ctx) return null;
      ctx.drawImage(source, 1, 1, 1, 1, 0, 0, 1, 1);
      const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
      color = `rgb(${r}, ${g}, ${b})`;
      this.bgColors.set(page, color);
      return color;
    } catch {
      return null;
    }
  }

  /** The best stand-in for a page not rendered at the size wanted: its
   *  largest render at another size, else its still. */
  standIn(page: number): HTMLCanvasElement | undefined {
    let best: HTMLCanvasElement | undefined;
    const prefix = `${page}@`;
    for (const [key, c] of this.cache) if (key.startsWith(prefix) && (!best || c.width > best.width)) best = c;
    return best ?? this.stills.get(page);
  }

  // --- Requests ---

  /** The job a full render of `page` at this size is. Needs its base size known. */
  private fullSpec(page: number, opts: RenderOptions) {
    const fit = SlideRenderer.fit(this.base.get(page)!, opts);
    return { key: `${page}@${fit.width}x${fit.height}`, page, ...fit, still: false };
  }

  private stillSpec(page: number) {
    const base = this.base.get(page)!;
    const scale = STILL_WIDTH / base.width;
    return { key: stillKey(page), page, scale, width: STILL_WIDTH, height: Math.round(base.height * scale), still: true };
  }

  /** Ask for a full render; `waiter` hears of it (at once, when cached).
   *  The page's base size must be known (baseSize). Returns the job's key. */
  requestFull(page: number, opts: RenderOptions, priority: Priority, waiter: Waiter): string {
    const spec = this.fullSpec(page, opts);
    this.enqueue(spec, priority, waiter);
    return spec.key;
  }

  /** Ask for a page's still, as requestFull. */
  requestStill(page: number, priority: Priority, waiter: Waiter): string {
    const spec = this.stillSpec(page);
    this.enqueue(spec, priority, waiter);
    return spec.key;
  }

  /** A full render, as a promise of the (cached, never mounted) canvas. */
  async render(page: number, opts: RenderOptions): Promise<HTMLCanvasElement> {
    await this.baseSize(page);
    return new Promise((resolve, reject) => this.requestFull(page, opts, Priority.Visible, { resolve, reject }));
  }

  /** Queue the slides around `page` at this size, dropping older prefetches. */
  async ahead(page: number, offsets: number[], opts: RenderOptions) {
    for (const [key, job] of this.jobs) {
      if (job.priority === Priority.Ahead && job !== this.running) this.jobs.delete(key);
    }
    for (const off of offsets) {
      const n = page + off;
      if (n < 1 || n > this.pdf.numPages) continue;
      await this.baseSize(n);
      if (this.disposed) return;
      const spec = this.fullSpec(n, opts);
      if (!this.cache.has(spec.key)) this.enqueue(spec, Priority.Ahead, null);
    }
  }

  /** The main view moved to `page`: keep what's around it, let the rest go. */
  setFocus(page: number) {
    this.led = true;
    if (page === this.focus) return;
    this.focus = page;
    for (const n of [...this.decoded]) this.release(n);
  }

  /** Take a waiter back. A full render nobody wants anymore is dropped
   *  (cancelled, if it's running): the view moved on. A still is worth
   *  finishing, just not ahead of anything else. */
  forget(key: string, waiter: Waiter) {
    const job = this.jobs.get(key);
    if (!job || !job.waiters.delete(waiter) || job.waiters.size) return;
    if (job.still) {
      job.priority = Priority.Background;
      return;
    }
    if (job.priority >= Priority.Ahead) return;
    if (job === this.running) job.task?.cancel();
    else this.jobs.delete(key);
  }

  private enqueue(spec: Omit<Job, "priority" | "seq" | "waiters">, priority: Priority, waiter: Waiter | null) {
    if (this.disposed) {
      waiter?.reject(new Cancelled());
      return;
    }
    const done = spec.still ? this.stills.get(spec.page) : this.cached(spec.page, spec.width, spec.height);
    if (done) {
      waiter?.resolve(done);
      return;
    }
    let job = this.jobs.get(spec.key);
    if (!job) {
      job = { ...spec, priority, seq: this.seq++, waiters: new Set() };
      this.jobs.set(spec.key, job);
    } else if (priority < job.priority) {
      job.priority = priority;
      job.seq = this.seq++;
    }
    if (waiter) job.waiters.add(waiter);
    // Something less wanted is drawing: make way.
    const r = this.running;
    if (r && r !== job && r.priority > priority && r.priority >= Priority.Ahead) {
      r.preempted = true;
      r.task?.cancel();
    }
    this.pump();
  }

  // --- The queue ---

  private next(): Job | undefined {
    let best: Job | undefined;
    for (const job of this.jobs.values()) {
      if (!best || job.priority < best.priority || (job.priority === best.priority && job.seq < best.seq)) best = job;
    }
    return best;
  }

  private pump() {
    if (this.running || this.disposed) return;
    let job = this.next();
    if (!job) {
      job = this.nextBackgroundStill();
      if (!job) return;
      this.jobs.set(job.key, job);
    }
    this.running = job;
    void this.run(job);
  }

  private async run(job: Job) {
    try {
      const canvas = await this.draw(job);
      if (this.disposed) return;
      this.jobs.delete(job.key);
      if (job.still) this.putStill(job.page, canvas);
      else this.putCache(job.key, canvas);
      for (const w of job.waiters) w.resolve(canvas);
      this.painted();
      this.backgroundStarted = true;
    } catch (err) {
      if (this.disposed) return;
      if (job.preempted && isCancelled(err)) {
        // Back in the queue, behind what pushed it out.
        job.preempted = false;
        job.task = undefined;
      } else {
        this.jobs.delete(job.key);
        for (const w of job.waiters) w.reject(err);
      }
    } finally {
      if (this.running === job) this.running = null;
      if (!this.disposed) {
        this.release(job.page);
        // Background work leaves the main thread a turn between pages.
        const next = this.next();
        if (next && next.priority < Priority.Background) this.pump();
        else setTimeout(() => this.pump(), 0);
      }
    }
  }

  private async draw(job: Job): Promise<HTMLCanvasElement> {
    const page = await this.pdf.getPage(job.page);
    if (job.preempted || (job.waiters.size === 0 && !job.still && job.priority < Priority.Ahead)) throw new Cancelled();
    const viewport = page.getViewport({ scale: job.scale });
    const canvas = document.createElement("canvas");
    canvas.width = job.width;
    canvas.height = job.height;
    this.decoded.add(job.page);
    job.task = page.render({ canvasContext: canvas.getContext("2d")!, canvas, viewport });
    try {
      await job.task.promise;
    } catch (err) {
      canvas.width = canvas.height = 0;
      throw err;
    }
    return canvas;
  }

  /** The missing still nearest the slide shown, within the stills' budget. */
  private nextBackgroundStill(): Job | undefined {
    if (!this.backgroundStarted || !this.led) return undefined;
    const n = this.pdf.numPages;
    for (let d = 0; d < n; d++) {
      for (const page of d ? [this.focus + d, this.focus - d] : [this.focus]) {
        if (page < 1 || page > n || this.stills.has(page)) continue;
        // Out of budget: stop at what fits around the slide shown.
        if (this.stillsPixels >= STILLS_MAX_PIXELS) return undefined;
        const base = this.base.get(page);
        if (!base) {
          // Its size first; picked up on the next turn.
          void this.baseSize(page).then(() => this.pump(), () => {});
          return undefined;
        }
        const scale = STILL_WIDTH / base.width;
        return {
          key: stillKey(page),
          page,
          scale,
          width: STILL_WIDTH,
          height: Math.round(base.height * scale),
          still: true,
          priority: Priority.Background,
          seq: this.seq++,
          waiters: new Set(),
        };
      }
    }
    return undefined;
  }

  /** Let pdf.js drop a page's decoded images once it's far from the slide shown. */
  private release(page: number) {
    if (page >= this.focus - KEEP_BEHIND && page <= this.focus + KEEP_AHEAD) return;
    if (this.running?.page === page) return;
    for (const job of this.jobs.values()) if (job.page === page) return;
    if (!this.decoded.delete(page)) return;
    void this.pdf.getPage(page).then((p) => p.cleanup(), () => {});
  }

  private putCache(key: string, canvas: HTMLCanvasElement) {
    this.cache.set(key, canvas);
    this.cachePixels += canvas.width * canvas.height;
    for (const [oldest, old] of this.cache) {
      if (this.cachePixels <= CACHE_MAX_PIXELS || oldest === key) break;
      this.cache.delete(oldest);
      this.cachePixels -= old.width * old.height;
      // Release the backing store now rather than whenever GC gets to it.
      old.width = old.height = 0;
    }
  }

  private putStill(page: number, canvas: HTMLCanvasElement) {
    this.stills.set(page, canvas);
    this.stillsPixels += canvas.width * canvas.height;
    while (this.stillsPixels > STILLS_MAX_PIXELS && this.stills.size > 1) {
      // Furthest from the slide shown goes.
      let far = -1;
      for (const n of this.stills.keys()) if (n !== page && (far < 0 || Math.abs(n - this.focus) > Math.abs(far - this.focus))) far = n;
      if (far < 0) break;
      const old = this.stills.get(far)!;
      this.stills.delete(far);
      this.stillsPixels -= old.width * old.height;
      old.width = old.height = 0;
    }
  }
}


// --- Showing a page in a container ---

interface ViewState {
  /** When this view last asked for a page. */
  last: number;
}
const views = new WeakMap<HTMLElement, ViewState>();

export interface ShowOptions {
  /** Leave a container that already shows something alone. */
  ifEmpty?: boolean;
  /** Called once the page (or its stand-in) is on screen. */
  onPainted?: () => void;
  /** Show the page's still (thumbnails) rather than a full render. */
  still?: boolean;
  /** This is the main view: what's kept and stilled first follows it. */
  focus?: boolean;
  /** Pages to render ahead, relative to this one, at this view's size. */
  ahead?: number[];
  /** Parts of the page to mask in its background colour until `drawn`
   *  settles: where plugins draw over it (PluginHost.pageCover), so its
   *  placeholder doesn't show before they do. */
  cover?: PageCover | null;
}

/** Parts of a page (page fractions) masked until `drawn` settles. */
export interface PageCover {
  rects: { x: number; y: number; w: number; h: number }[];
  drawn: Promise<void>;
  atomicMs?: number;
}

/**
 * Mask parts of the page shown in `container` in the page's background
 * colour (read off its top-left corner, which on a slide is almost always
 * the background), until `cover.drawn` settles. Returns what takes them off.
 */
function maskCovered(container: HTMLElement, cover: PageCover, color: string | null): () => void {
  const canvas = displayCanvas(container);
  if (!canvas || !canvas.width || !canvas.height || !color) return () => {};
  // Where the page is drawn in the container (object-fit: contain).
  const cw = container.clientWidth;
  const ch = container.clientHeight;
  const scale = Math.min(cw / canvas.width, ch / canvas.height);
  const pw = canvas.width * scale;
  const ph = canvas.height * scale;
  const left = (cw - pw) / 2;
  const top = (ch - ph) / 2;
  const masks = cover.rects.map((r) => {
    const el = document.createElement("div");
    Object.assign(el.style, {
      position: "absolute",
      pointerEvents: "none",
      background: color,
      left: `${left + r.x * pw}px`,
      top: `${top + r.y * ph}px`,
      width: `${r.w * pw}px`,
      height: `${r.h * ph}px`,
    });
    container.appendChild(el);
    return el;
  });
  const remove = () => {
    for (const el of masks) el.remove();
  };
  void cover.drawn.then(remove);
  return remove;
}

/** The container's one canvas, created on first use. */
function displayCanvas(container: HTMLElement): HTMLCanvasElement | null {
  const c = container.firstElementChild;
  return c instanceof HTMLCanvasElement && c.dataset.slideCanvas !== undefined ? c : null;
}

/**
 * Draw `source` into the container's canvas at width × height, swapping in a
 * new canvas (drawn before it's mounted) when the size changes — never a
 * frame with nothing on it.
 */
function paint(container: HTMLElement, source: HTMLCanvasElement, width: number, height: number) {
  let canvas = displayCanvas(container);
  if (!canvas || canvas.width !== width || canvas.height !== height) {
    const fresh = document.createElement("canvas");
    fresh.dataset.slideCanvas = "";
    fresh.width = width;
    fresh.height = height;
    fresh.style.width = "100%";
    fresh.style.height = "100%";
    fresh.style.objectFit = "contain";
    fresh.style.display = "block";
    draw(fresh, source);
    // Only the canvas is swapped: anything else in the container (a cover's
    // masks) stays.
    if (canvas) canvas.replaceWith(fresh);
    else container.prepend(fresh);
    canvas = fresh;
  } else {
    draw(canvas, source);
  }
  canvas.dataset.painted = "";
}

function draw(canvas: HTMLCanvasElement, source: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d")!;
  if (source.width !== canvas.width || source.height !== canvas.height) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    // A stand-in at another size: the slide behind it would show through
    // a page with transparent parts.
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
}

/**
 * Show a page in `container`, fitted the way object-fit: contain shows it.
 * Whatever is ready shows at once — its render at this size, else a stand-in
 * (another size, or its still) until the render lands. Call the returned
 * function when the page is no longer wanted: a late render is then dropped.
 */
export function showPage(
  renderer: SlideRenderer,
  container: HTMLElement,
  page: number,
  opts: RenderOptions,
  { ifEmpty = false, onPainted, still = false, focus = false, ahead, cover }: ShowOptions = {},
): () => void {
  if (ifEmpty && displayCanvas(container)?.dataset.painted !== undefined) return () => {};
  let stale = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const asked: [string, Waiter][] = [];
  let paintedOnce = false;
  let unmask = () => {};
  let atomicTimer: ReturnType<typeof setTimeout> | undefined;
  const painted = (source: HTMLCanvasElement, needsMask: boolean) => {
    if (paintedOnce) return;
    paintedOnce = true;
    if (cover && needsMask) unmask = maskCovered(container, cover, renderer.bgColor(page, source));
    onPainted?.();
  };

  const now = performance.now();
  const view = views.get(container) ?? { last: -Infinity };
  const flipping = now - view.last < SETTLE_MS;
  view.last = now;
  views.set(container, view);
  if (focus) renderer.setFocus(page);

  // When switching between slides and a pre-built media layer covers the new
  // slide, hold the PDF canvas swap briefly (atomicMs) so the covering iframe
  // can flip its pre-built layer first and both paint on the exact same frame
  // with zero blank-mask flash.
  let atomicGate: Promise<boolean> | null = null;
  if (cover?.atomicMs && !flipping && displayCanvas(container)?.dataset.painted !== undefined) {
    atomicGate = new Promise<boolean>((resolve) => {
      let done = false;
      const finish = (ready: boolean) => {
        if (done) return;
        done = true;
        clearTimeout(atomicTimer);
        resolve(ready);
      };
      atomicTimer = setTimeout(() => finish(false), cover.atomicMs);
      void cover.drawn.then(() => finish(true));
    });
  }

  const paintCanvas = (source: HTMLCanvasElement, size: Size, then?: () => void) => {
    const apply = (ready: boolean) => {
      if (stale) return;
      paint(container, source, size.width, size.height);
      painted(source, !ready);
      then?.();
    };
    if (atomicGate) {
      const gate = atomicGate;
      atomicGate = null;
      void gate.then(apply);
    } else {
      apply(false);
    }
  };

  const goAhead = () => {
    if (!stale && ahead?.length) void renderer.ahead(page, ahead, opts);
  };

  /** Ask for the page (full, or its still) and paint it at `size` when it lands. */
  const request = (kind: "full" | "still", priority: Priority, size: Size, then?: () => void) => {
    const w: Waiter = {
      resolve: (c) => {
        if (stale) return;
        paintCanvas(c, size, then);
      },
      reject: (err) => {
        if (!stale && !isCancelled(err)) console.warn(`Couldn't render page ${page}:`, err);
      },
    };
    const key = kind === "still" ? renderer.requestStill(page, priority, w) : renderer.requestFull(page, opts, priority, w);
    asked.push([key, w]);
  };

  const start = (base: Size) => {
    if (stale) return;
    if (still) {
      const scale = STILL_WIDTH / base.width;
      request("still", Priority.VisibleStill, { width: STILL_WIDTH, height: Math.round(base.height * scale) });
      return;
    }
    const fit = SlideRenderer.fit(base, opts);
    const hit = renderer.cached(page, fit.width, fit.height);
    if (hit) {
      paintCanvas(hit, fit, () => {
        if (flipping) timer = setTimeout(goAhead, SETTLE_MS);
        else goAhead();
      });
      return;
    }
    const standIn = renderer.standIn(page);
    if (standIn) {
      paintCanvas(standIn, fit);
    } else if (flipping) {
      // Nothing to show yet and more coming: a still is what's worth making.
      request("still", Priority.Visible, fit);
    }
    // The full render, then the slides either side. Flipping through, it
    // waits for the view to stop.
    const full = () => request("full", Priority.Visible, fit, goAhead);
    if (flipping) timer = setTimeout(full, SETTLE_MS);
    else full();
  };

  const known = renderer.baseSizeNow(page);
  if (known) start(known);
  else
    renderer.baseSize(page).then(start, (err) => {
      if (!stale && !isCancelled(err)) console.warn(`Couldn't render page ${page}:`, err);
    });

  return () => {
    stale = true;
    clearTimeout(timer);
    clearTimeout(atomicTimer);
    // Masks belong to this page: the next one brings its own.
    unmask();
    for (const [key, w] of asked) renderer.forget(key, w);
  };
}
