// Thin wrapper around the Umami tracker loaded in index.html. The script is
// absent in dev builds and blocked by plenty of extensions, so every call has
// to survive `window.umami` being undefined — analytics must never take the
// presentation down with it.

declare global {
  interface Window {
    umami?: {
      track: (name: string, data?: Record<string, unknown>) => void;
      // Umami 3.5+ error tracking. Absent on older trackers (and on a cached
      // pre-3.5 script.js), so callers must not assume it exists.
      captureException?: (
        error: unknown,
        options?: { tags?: Record<string, string>; fingerprint?: string[] }
      ) => Promise<void>;
    };
    presioBeforeSend?: (type: string, payload: Record<string, unknown>) => Record<string, unknown>;
  }
}

// Query parameters worth measuring. Everything else is dropped, because URLs
// also carry a deck's address (/present?from=) and controller tokens (/start?t=).
const KEPT_PARAMS = /^(role|plugins|ref|utm_\w+)$/;

function cleanUrl(value: unknown): unknown {
  if (typeof value !== "string" || !value.includes("?")) return value;
  const [path, query] = value.split("#")[0].split(/\?(.*)/s);
  const kept = new URLSearchParams([...new URLSearchParams(query)].filter(([key]) => KEPT_PARAMS.test(key))).toString();
  return kept ? `${path}?${kept}` : path;
}

// The tracker passes every payload through here (data-before-send in
// index.html). It attaches document.title, which names the open deck.
const beforeSend: Window["presioBeforeSend"] = (_type, payload) => ({
  ...payload,
  ...("title" in payload ? { title: "Presio" } : {}),
  ...("url" in payload ? { url: cleanUrl(payload.url) } : {}),
  ...("referrer" in payload ? { referrer: cleanUrl(payload.referrer) } : {}),
});
if (typeof window !== "undefined") window.presioBeforeSend = beforeSend;

export function track(name: string, data?: Record<string, unknown>) {
  try {
    window.umami?.track(name, data);
  } catch {
    // Swallow: a failed beacon is never worth surfacing to a presenter.
  }
}

// Report an error we caught ourselves (uncaught ones and unhandled rejections
// are picked up by the tracker on its own, via data-errors in index.html).
// Shows up under Umami's Errors, grouped into issues and linked to the visit.
export function captureException(error: unknown, tags?: Record<string, string>) {
  try {
    void window.umami?.captureException?.(error, tags ? { tags } : undefined)?.catch(() => {});
  } catch {
    // Same rule as track(): reporting must never become the failure.
  }
}

// Session recording (Umami's recorder.js, rrweb underneath). Elements showing a
// deck's name, and the file inputs it's picked with, carry `rr-block`, and
// <title> `rr-mask`, to stay out of it. Not in
// index.html: it watches every DOM mutation, which a viewer — repainting the
// slide for a whole talk on whatever device the audience brought — shouldn't
// pay for, and the audience isn't who we're studying. So it's injected only
// once a page is known not to be a viewer (App for every route but /s/:id,
// Presentation once the role settles as controller). Sampled here rather than
// by the script's own data-sample-rate, so the unsampled majority never even
// downloads it; the draw is kept per tab, so a reload doesn't re-roll it.
const RECORDER_SRC = "https://analytics.presio.ch/recorder.js";
const WEBSITE_ID = "3b9c85c6-1dae-4a30-9508-200f274cb857";
const RECORD_SAMPLE_RATE = 0.1;
const RECORD_SAMPLED_KEY = "presio-record-sampled";

let recording = false;

function sampled(): boolean {
  try {
    let draw = sessionStorage.getItem(RECORD_SAMPLED_KEY);
    if (draw === null) {
      draw = Math.random() < RECORD_SAMPLE_RATE ? "1" : "0";
      sessionStorage.setItem(RECORD_SAMPLED_KEY, draw);
    }
    return draw === "1";
  } catch {
    return Math.random() < RECORD_SAMPLE_RATE;
  }
}

export function startRecording() {
  if (recording || !import.meta.env.PROD) return;
  recording = true;
  if (!sampled()) return;
  const script = document.createElement("script");
  script.src = RECORDER_SRC;
  script.async = true;
  script.dataset.websiteId = WEBSITE_ID;
  script.dataset.sampleRate = "1";
  script.dataset.maskLevel = "moderate";
  script.dataset.maxDuration = "300000";
  document.head.appendChild(script);
}

// SHA-256 of raw bytes, hex-encoded. Lets events fingerprint content (e.g.
// tell a recompiled deck apart from an identical re-upload) without any file
// contents leaving the browser — only the digest itself is ever sent.
export async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
