// An HTML animation's poster: a still from the animation itself, for the
// thumbnails, Next Slide and a downloaded PDF. The page renders it (the
// runtime's snapshot, see html-runtime.js) in a sandboxed frame of its own,
// off screen at the item's shape, one animation at a time.

import { parseKeyframes, type Placement } from "./placements";

const WIDTH = 960;
const TIMEOUT_MS = 20_000;

let queue: Promise<unknown> = Promise.resolve();

// By document: the keyframes its page declared while its poster was made.
const declared = new WeakMap<() => string, number[]>();
let onDeclared = () => {};

/** Called when a page declares keyframes (expectedKeyframes may have changed). */
export function watchKeyframes(cb: () => void) {
  onDeclared = cb;
}

/** The keyframes an animation will have: the deck's, else its page's own — as
 *  it declared them when its poster was made, or before that by its meta tag. */
export function expectedKeyframes(p: Placement): number[] {
  return p.keyframes.length ? p.keyframes : ((p.srcdoc && declared.get(p.srcdoc)) ?? p.metaKeyframes);
}

/** A PNG data URL of the animation at its poster time, or null. */
export function htmlPoster(p: Placement): Promise<string | null> {
  const next = queue.then(() => snapshot(p));
  queue = next.catch(() => null);
  return next;
}

function snapshot(p: Placement): Promise<string | null> {
  const srcdoc = p.srcdoc?.();
  if (!srcdoc) return Promise.resolve(null);
  return new Promise((done) => {
    const f = document.createElement("iframe");
    f.setAttribute("sandbox", "allow-scripts");
    f.setAttribute("aria-hidden", "true");
    f.tabIndex = -1;
    const height = Math.round(WIDTH / (p.aspect > 0 ? p.aspect : 16 / 9));
    // Laid out (unlike display: none), so the page has a size to draw at.
    f.style.cssText = `position:fixed;left:-${WIDTH * 2}px;top:0;width:${WIDTH}px;height:${height}px;border:0;pointer-events:none`;
    const finish = (url: string | null) => {
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      f.remove();
      done(url);
    };
    const onMessage = (e: MessageEvent) => {
      if (e.source !== f.contentWindow || e.data?.presio !== "html") return;
      if (e.data.type === "needBlobs") {
        f.contentWindow?.postMessage({ presio: "html", cmd: "blobs", blobs: p.blobs?.() ?? {} }, "*");
      } else if (e.data.type === "keyframes") {
        declared.set(p.srcdoc!, parseKeyframes(e.data.times));
        onDeclared();
      } else if (e.data.type === "ready") {
        f.contentWindow?.postMessage({ presio: "html", cmd: "snapshot", t: p.posterAt, scale: 1 }, "*");
      } else if (e.data.type === "snapshot") {
        finish(typeof e.data.url === "string" && e.data.url.startsWith("data:image/") ? e.data.url : null);
      }
    };
    const timer = setTimeout(() => finish(null), TIMEOUT_MS);
    window.addEventListener("message", onMessage);
    f.srcdoc = srcdoc;
    document.body.append(f);
  });
}
