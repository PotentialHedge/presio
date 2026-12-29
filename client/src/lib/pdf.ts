import type { getDocument, PDFDocumentProxy, PDFPageProxy, PDFWorker } from "pdfjs-dist";
import pdfWorker from "./pdfWorker.ts?worker&url";
import { SlideRenderer, showPage, type RenderOptions, type ShowOptions } from "./slideRenderer";

// pdf.js itself is loaded on first use, not at import: this module sits under
// the home page, which would otherwise parse the whole library before it can
// paint, though most visits there never open a deck.
let pdfjs: Promise<typeof import("pdfjs-dist")> | null = null;
function loadPdfjs() {
  pdfjs ??= import("pdfjs-dist").then((lib) => {
    lib.GlobalWorkerOptions.workerSrc = pdfWorker;
    return lib;
  });
  return pdfjs;
}

/**
 * One worker for every document, started as soon as a page knows it will open
 * one (see preloadPdf). Spinning a worker up means fetching and parsing pdf.js's
 * largest script, which otherwise only began once the deck's bytes were in
 * hand — and again for every deck swapped in later. A worker handed to
 * getDocument outlives the documents' loading tasks, so destroyPdf still frees
 * a document without taking the worker down with it.
 */
let sharedWorker: PDFWorker | null = null;
async function loadWorker(): Promise<PDFWorker> {
  const lib = await loadPdfjs();
  if (!sharedWorker || sharedWorker.destroyed) {
    sharedWorker = workerFactory ? lib.PDFWorker.create({ port: workerFactory() }) : new lib.PDFWorker();
  }
  return sharedWorker;
}

/** How to start the worker, where a URL won't do: a page that can't run a
 *  worker from where its scripts are served (the VS Code preview, whose
 *  resources are on another origin) starts an inlined one instead. */
let workerFactory: (() => Worker) | null = null;
export function setPdfWorkerFactory(factory: () => Worker): void {
  workerFactory = factory;
}

/** Start loading pdf.js and its worker ahead of the first openPdf(). */
export function preloadPdf(): void {
  void loadWorker().catch(() => { /* openPdf surfaces the failure */ });
}

type DocumentSource = Exclude<Parameters<typeof getDocument>[0], string | URL | ArrayBuffer | ArrayBufferView>;

/**
 * The loading task that owns each open document.
 *
 * pdf.js v6 moved `destroy()` off PDFDocumentProxy and onto the loading task.
 * Documents are handed around this app as plain proxies — held in React state,
 * stashed in refs, prefetched and adopted later — so threading a second value
 * alongside every one of them would touch the whole presentation lifecycle.
 * Keeping the pairing here instead means callers still hold a document and say
 * destroyPdf(doc), exactly as they said doc.destroy() before.
 *
 * Weak, so a document dropped without being destroyed doesn't pin its task.
 */
const loadingTasks = new WeakMap<PDFDocumentProxy, ReturnType<typeof getDocument>>();

/**
 * Whether a part of a range-loaded deck couldn't be fetched. pdf.js can't be
 * told: it waits for the missing bytes forever, while opening the document or
 * on every slide that needs them.
 */
class LoadFailure {
  error: unknown = null;
  private listeners = new Set<(error: unknown) => void>();

  fail(error: unknown) {
    if (this.error) return;
    this.error = error;
    for (const l of [...this.listeners]) l(error);
  }

  /** Calls `listener` once, right away if it has already failed. */
  on(listener: (error: unknown) => void): () => void {
    if (this.error) listener(this.error);
    else this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
}
const loadFailures = new WeakMap<PDFDocumentProxy, LoadFailure>();

/** Hear when a part of this deck couldn't be loaded, so slides not shown yet never will be. */
export function onDeckLoadFailure(pdf: PDFDocumentProxy, listener: () => void): () => void {
  return loadFailures.get(pdf)?.on(listener) ?? (() => {});
}

/** Open a PDF and remember the task that owns it. */
export async function openPdf(source: DocumentSource, failure?: LoadFailure): Promise<PDFDocumentProxy> {
  const [{ getDocument }, worker] = await Promise.all([loadPdfjs(), loadWorker()]);
  const task = getDocument({ ...source, worker });
  try {
    const doc = await (failure
      ? Promise.race([task.promise, new Promise<never>((_, reject) => failure.on(reject))])
      : task.promise);
    loadingTasks.set(doc, task);
    if (failure) loadFailures.set(doc, failure);
    return doc;
  } catch (e) {
    // A failed load still holds its share of the worker; nobody else can free it.
    void task.destroy();
    throw e;
  }
}

/**
 * Release a document's worker. Safe to call with null/undefined, and safe to
 * call twice — both of which the prefetch paths rely on.
 */
export function destroyPdf(doc: PDFDocumentProxy | null | undefined): void {
  if (!doc) return;
  void loadingTasks.get(doc)?.destroy();
}

/** One of a deck's sidecar attachments, with its bytes resolved. */
export interface PdfAttachment {
  filename: string;
  content: Uint8Array;
  /** For a file attached to a page (a FileAttachment annotation, as LaTeX's
   *  attachfile makes) rather than to the document: its 1-based page. */
  page?: number;
  /** Where that annotation sits on its page: fractions of the page, top-left origin. */
  rect?: { x: number; y: number; w: number; h: number };
}

/**
 * Resolves once a page of this document has been painted (see renderPage).
 *
 * Reading every page's annotations queues one request per page on the same
 * worker that renders, and on a long deck that queue sat in front of the
 * first slide. Background scans wait on this instead — or on a short timeout,
 * for a document nobody renders.
 */
const firstPaints = new WeakMap<PDFDocumentProxy, { done: Promise<void>; resolve: () => void }>();
function firstPaint(pdf: PDFDocumentProxy) {
  let entry = firstPaints.get(pdf);
  if (!entry) {
    let resolve!: () => void;
    const done = new Promise<void>((r) => { resolve = r; });
    entry = { done, resolve };
    firstPaints.set(pdf, entry);
  }
  return entry;
}
const FIRST_PAINT_WAIT_MS = 1500;

/** How many pages or attachments a background scan has in flight at once:
 *  enough to hide the worker round trip, few enough that a slide change
 *  doesn't queue behind the rest. */
const SCAN_CONCURRENCY = 8;

export interface PageAnnotations {
  page: PDFPageProxy;
  // pdf.js types annotation data loosely.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  annotations: any[];
}

/**
 * Every page's annotations, in page order, read once per document.
 *
 * Links, attachment detection and plugins' attachments all need this, and
 * each used to walk the whole document on its own.
 */
const annotationScans = new WeakMap<PDFDocumentProxy, Promise<PageAnnotations[]>>();
export function pageAnnotations(pdf: PDFDocumentProxy): Promise<PageAnnotations[]> {
  let scan = annotationScans.get(pdf);
  if (!scan) {
    scan = (async () => {
      await Promise.race([
        firstPaint(pdf).done,
        new Promise((r) => setTimeout(r, FIRST_PAINT_WAIT_MS)),
      ]);
      const out: PageAnnotations[] = new Array(pdf.numPages);
      let next = 1;
      const work = async () => {
        while (next <= pdf.numPages) {
          const n = next++;
          const page = await pdf.getPage(n);
          out[n - 1] = { page, annotations: await page.getAnnotations() };
        }
      };
      await Promise.all(Array.from({ length: Math.min(SCAN_CONCURRENCY, pdf.numPages) }, work));
      return out;
    })();
    annotationScans.set(pdf, scan);
  }
  return scan;
}

/** Each page's file attachment annotations (LaTeX's attachfile makes these). */
async function fileAnnotations(pdf: PDFDocumentProxy) {
  return (await pageAnnotations(pdf)).map(({ page, annotations }) => ({
    page,
    annotations: annotations.filter((a) => a.subtype === "FileAttachment" && a.fileId),
  }));
}

/**
 * Whether the deck carries any sidecar attachments at all, on the document
 * or on a page.
 *
 * Separate from readAttachments() because the answer is just a count: pulling
 * every attachment's bytes to find out would fetch the whole sidecar payload
 * for a boolean.
 */
export async function hasAttachments(pdf: PDFDocumentProxy): Promise<boolean> {
  const raw = await pdf.getAttachments();
  if (raw && raw.size > 0) return true;
  return (await fileAnnotations(pdf)).some((p) => p.annotations.length > 0);
}

/**
 * Every attachment's filename, document's then pages', without their bytes —
 * all that deciding which plugins a deck activates needs.
 */
export async function attachmentNames(pdf: PDFDocumentProxy): Promise<string[]> {
  const raw = await pdf.getAttachments();
  const names = [...(raw ?? [])].map(([id, entry]) => entry.filename ?? id);
  for (const { annotations } of await fileAnnotations(pdf)) {
    for (const ann of annotations) names.push(ann.file?.filename ?? ann.fileId);
  }
  return names;
}

/**
 * Just the bytes a view shows. The worker copies attachments out before
 * posting them (pdfWorkerReplies.ts); this is for one that didn't, so a
 * cached attachment never holds a whole copy of the file.
 */
function ownBytes(content: Uint8Array): Uint8Array {
  return content.buffer.byteLength > content.byteLength * 2 + 65536 ? content.slice() : content;
}

/**
 * Read a deck's attachments, bytes included: the document's own, then each
 * page's in page order.
 *
 * v6 returns a Map rather than a plain object, and an entry's `content` is
 * only populated when the bytes happen to be loaded already. The old
 * `Object.keys`/`Object.values` call sites read a Map as empty, which turned a
 * deck full of notes into a deck with none — silently, because the casts they
 * used hid the change from the compiler.
 */
export async function readAttachments(pdf: PDFDocumentProxy): Promise<PdfAttachment[]> {
  const out: PdfAttachment[] = [];
  const raw = await pdf.getAttachments();
  const docEntries = [...(raw ?? [])];
  if (docEntries.length) {
    const resolved: (PdfAttachment | null)[] = new Array(docEntries.length).fill(null);
    let next = 0;
    const work = async () => {
      while (next < docEntries.length) {
        const idx = next++;
        const [id, entry] = docEntries[idx];
        const content = entry.content ?? (await pdf.getAttachmentContent(id));
        if (content) resolved[idx] = { filename: entry.filename ?? id, content: ownBytes(content) };
      }
    };
    await Promise.all(Array.from({ length: Math.min(SCAN_CONCURRENCY, docEntries.length) }, work));
    for (const item of resolved) if (item) out.push(item);
  }

  for (const [i, { page, annotations }] of (await fileAnnotations(pdf)).entries()) {
    const n = i + 1;
    if (!annotations.length) continue;
    const viewport = page.getViewport({ scale: 1 });
    for (const ann of annotations) {
      const raw = await pdf.getAttachmentContent(ann.fileId);
      if (!raw) continue;
      const content = ownBytes(raw);
      // The rect is in PDF user space (bottom-left origin); the viewport flips
      // it to the top-left origin plugins' layers use.
      const [rx1, ry1, rx2, ry2] = ann.rect as [number, number, number, number];
      const [x1, y1] = viewport.convertToViewportPoint(rx1, ry1);
      const [x2, y2] = viewport.convertToViewportPoint(rx2, ry2);
      const rect = {
        x: Math.min(x1, x2) / viewport.width,
        y: Math.min(y1, y2) / viewport.height,
        w: Math.abs(x2 - x1) / viewport.width,
        h: Math.abs(y2 - y1) / viewport.height,
      };
      out.push({ filename: ann.file?.filename ?? ann.fileId, content, page: n, rect });
    }
  }
  return out;
}

/** iOS/iPadOS, where every browser is WebKit. iPadOS reports as a Mac but has touch points. */
const isIOS =
  typeof navigator !== "undefined" &&
  (/iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));

/** Safari on macOS: a UA that says Safari without naming another engine's browser. */
const isDesktopSafari =
  typeof navigator !== "undefined" &&
  !isIOS &&
  /^((?!chrome|chromium|crios|fxios|edg|android).)*safari/i.test(navigator.userAgent);

/**
 * Whether a failed load is worth another go: the connection dropped (each
 * browser words that its own way: Safari's "Load failed", Chrome's "Failed to
 * fetch", Firefox's "NetworkError …"), or the server had a moment (5xx). A
 * 404 or a broken PDF won't fix itself.
 */
export function isTransient(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  const status = (e as { status?: number }).status;
  if (typeof status === "number") return status === 0 || status >= 500;
  return e.name === "TypeError" || /load failed|failed to fetch|networkerror|network connection/i.test(e.message);
}

const RETRY_DELAYS_MS = [1000, 3000, 8000];

/**
 * Run a deck download, retrying when the network drops it. Big decks are one
 * long download, and a room of laptops sharing a venue's Wi-Fi drops some:
 * at one 30-viewer talk, every few minutes a viewer's 35 MB load died partway
 * and left them on an error page until they thought to reload.
 */
async function withRetry<T>(load: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await load();
    } catch (e) {
      if (attempt >= RETRY_DELAYS_MS.length || !isTransient(e)) throw e;
      await new Promise((r) => setTimeout(r, RETRY_DELAYS_MS[attempt]));
    }
  }
}

export async function loadPdf(url: string): Promise<PDFDocumentProxy> {
  return withRetry(() => openUrl(url));
}

/** Minimum file size (bytes) where a HEAD + pure-range transport beats a
 *  plain GET (below this, one GET is faster than a HEAD + range round trip). */
const RANGE_TRANSPORT_MIN_BYTES = 262_144;

/**
 * Pure HTTP Range transport for pdf.js: avoids pdf.js's built-in initial full
 * GET (which on fast links pushes 8–40 MB down the wire before aborting).
 * Only used after a HEAD request confirms Accept-Ranges: bytes and a large
 * Content-Length.
 */
async function tryRangeTransport(url: string): Promise<{ source: DocumentSource; failure: LoadFailure } | null> {
  try {
    const [lib, head] = await Promise.all([loadPdfjs(), fetch(url, { method: "HEAD" })]);
    if (!head.ok) return null;
    const acceptRanges = head.headers.get("accept-ranges");
    const len = Number(head.headers.get("content-length"));
    if (!acceptRanges || acceptRanges.toLowerCase() !== "bytes" || !Number.isFinite(len) || len < RANGE_TRANSPORT_MIN_BYTES) {
      return null;
    }
    const transport = new lib.PDFDataRangeTransport(len, null, true);
    const failure = new LoadFailure();
    const controllers = new Set<AbortController>();
    transport.requestDataRange = (begin: number, end: number) => {
      const ac = new AbortController();
      controllers.add(ac);
      withRetry(async () => {
        ac.signal.throwIfAborted();
        const res = await fetch(url, { headers: { Range: `bytes=${begin}-${end - 1}` }, signal: ac.signal });
        if (res.status !== 206 && res.status !== 200) {
          throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
        }
        return res.arrayBuffer();
      })
        .then((buf) => {
          if (!ac.signal.aborted) transport.onDataRange(begin, new Uint8Array(buf));
        })
        .catch((e) => {
          // Aborted: the document was closed, nobody is waiting for this.
          if (!ac.signal.aborted) failure.fail(e);
        })
        .finally(() => controllers.delete(ac));
    };
    transport.abort = () => {
      for (const ac of controllers) ac.abort();
      controllers.clear();
    };
    return { source: { range: transport, rangeChunkSize: 524288, disableAutoFetch: true, disableStream: true }, failure };
  } catch {
    return null;
  }
}

async function openUrl(url: string): Promise<PDFDocumentProxy> {
  // Elsewhere, let pdf.js range-load: it reads the cross-reference table and
  // just the objects the first slide needs, so a large deck paints long before
  // the whole file has arrived (the rest keeps streaming in behind it). A
  // server that doesn't advertise byte ranges simply gets one full GET.
  //
  // Our storage only became range-capable cross-origin once Kong exposed
  // Accept-Ranges/Content-Range (deploy/volumes/api/kong.yml); until then every
  // browser took the full-GET path.
  //
  // On iOS fetch the whole file in one request instead: WebKit there
  // mishandles cross-origin 206 Partial Content responses, so range-loaded
  // PDFs that work on desktop fail on iOS. Desktop Safari keeps the streamed
  // full GET it always effectively had, until it has been checked against
  // range loading.
  if (isIOS) return openPdf({ url, disableRange: true, disableStream: true });
  if (isDesktopSafari) return openPdf({ url, disableRange: true });
  // Local blob: URLs are already in memory (no HTTP Range support).
  if (url.startsWith("blob:")) return openPdf({ url });
  const ranged = await tryRangeTransport(url);
  if (ranged) return openPdf(ranged.source, ranged.failure);
  // Fallback when HEAD isn't allowed or Accept-Ranges isn't exposed.
  return openPdf({ url, disableAutoFetch: true, disableStream: true });
}

export async function loadPdfData(data: Uint8Array): Promise<PDFDocumentProxy> {
  return openPdf({ data });
}

/**
 * A URL that fetches a synced deck's *current* bytes.
 *
 * A replace rewrites the stored object in place, so the deck's URL never
 * changes — and a browser (or the CDN in front of it) that already has the old
 * copy will happily serve it again. Keyed by something that changes when the
 * bytes do. Only for URLs we mint ourselves: see loadLatestPdf.
 */
export function freshPdfUrl(url: string, version: string | number): string {
  return `${url}${url.includes("?") ? "&" : "?"}v=${version}`;
}

/**
 * Load a synced deck's current bytes, whichever kind of URL it lives at.
 *
 * Our own storage URLs sit behind a CDN that keys on the full URL, so a version
 * parameter is what actually defeats it. An `external` URL belongs to whoever
 * published the deck and may be presigned, where an unknown parameter
 * invalidates the signature outright — there, `cache: "reload"` gets fresh
 * bytes without touching the URL, and needs no CORS preflight the way a
 * Cache-Control request header would.
 */
export async function loadLatestPdf(
  url: string,
  { external, version }: { external: boolean; version: string | number }
): Promise<PDFDocumentProxy> {
  if (!external) return loadPdf(freshPdfUrl(url, version));
  // One GET for the whole file, matching loadPdf's reasons for not ranging.
  const data = await withRetry(async () => {
    const res = await fetch(url, { cache: "reload" });
    if (!res.ok) throw Object.assign(new Error(`Failed to fetch the PDF (${res.status})`), { status: res.status });
    return new Uint8Array(await res.arrayBuffer());
  });
  return loadPdfData(data);
}

export type { RenderOptions, ShowOptions } from "./slideRenderer";
export { STILL_WIDTH } from "./slideRenderer";

/** What a slide view renders ahead, relative to the slide it shows: the next
 *  press, the previous one, and the one after next. */
export const SLIDE_AHEAD = [1, -1, 2];

/**
 * The renderer of the document on screen. One at a time: a different
 * document (a deck replaced, a plugin's presio.deck.save) drops everything the
 * last one rendered, or the next render of the same page and size would show
 * the previous document's.
 */
let active: SlideRenderer | null = null;
function rendererFor(pdf: PDFDocumentProxy): SlideRenderer {
  if (active?.pdf !== pdf) {
    active?.dispose();
    active = new SlideRenderer(pdf, () => firstPaint(pdf).resolve());
  }
  return active;
}

/** A page rendered at this size, as a canvas of the caller's own. */
export async function renderPage(
  pdf: PDFDocumentProxy,
  pageNum: number,
  opts: number | RenderOptions = {}
): Promise<HTMLCanvasElement> {
  const options: RenderOptions = typeof opts === "number" ? { scale: opts } : opts;
  const source = await rendererFor(pdf).render(pageNum, options);
  // A copy: the cached one is drawn from again, and a canvas mounted in one
  // place can't be in another.
  const out = document.createElement("canvas");
  out.width = source.width;
  out.height = source.height;
  out.getContext("2d")!.drawImage(source, 0, 0);
  return out;
}

export function clearCache() {
  active?.dispose();
  active = null;
}

/**
 * Renders a page and shows it in `container`, fitted the way object-fit:
 * contain shows it (see showPage). Call the returned function when the result
 * is no longer wanted — a late one is then dropped instead of covering a newer
 * page. With `ifEmpty`, a container that already shows something is left
 * alone. A page that fails to render leaves the container as it was.
 */
export function renderPageInto(
  container: HTMLElement,
  pdf: PDFDocumentProxy,
  pageNum: number,
  opts: RenderOptions,
  show: ShowOptions = {},
): () => void {
  return showPage(rendererFor(pdf), container, pageNum, opts, show);
}
