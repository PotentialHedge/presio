import type express from "express";
import { PLUGIN_FRAME_CSP } from "../security.js";

/**
 * Where the app gets the files it ships with: the built client, the agent docs
 * and the JSON schemas. On Node they are on disk (lib/nodeSite.ts); a Worker
 * has no disk, so there they are bundled or uploaded with it (worker/src/).
 */
export interface Site {
  /** One of the files in server/agent/content/. */
  doc(name: string): string;
  /** When those last changed (YYYY-MM-DD), for the sitemap. */
  docsUpdated(): string;
  /** The built client's index.html. */
  indexHtml(): string | Promise<string>;
  /** Serve the client's files, the schemas and local mode's decks. Left out
   *  where something in front of Express does it. */
  mount?(app: express.Express): void;
}

/**
 * The stored files that may be served at /files: decks, handouts, and decks from
 * before their files got a path per version (<code>.pdf). Never handoff/ or
 * history/, which only their sessions' routes hand out.
 */
export const isPublicFile = (path: string): boolean => /^((decks|handouts)\/([\w-]+\/)?)?[\w-]+\.pdf$/.test(path);

/** A stored file never changes, but goes when its deck ends: browsers may keep
 *  it, a cache shared by everyone may not. */
export const FILE_CACHE = "private, max-age=86400";

/**
 * The headers a static file needs beyond the app-wide ones, by its URL path.
 *
 * Built-in plugins (client/plugins/build.ts): their chunks are named by
 * content hash, so viewers and the edge may keep them for good; the index
 * and manifest are what changes, so those are always revalidated.
 * no-transform keeps the edge from rewriting them: Cloudflare's JavaScript
 * Detections injects a per-request script into HTML, so a plugin's index
 * would hash differently on every load and viewers would reject the
 * presenter's copy as "changed since".
 */
export function staticFileHeaders(urlPath: string): Record<string, string> {
  const headers: Record<string, string> = {};
  // The plugin API's types (/sdk/v1/presio.d.ts), which mime lookup
  // would call MPEG video.
  if (urlPath.endsWith(".d.ts")) headers["Content-Type"] = "text/plain; charset=utf-8";
  // The plugin frame swaps the app's policy for its own permissive one (see
  // PLUGIN_FRAME_CSP). It replaces, not joins, the app policy: two policies
  // would intersect and block the inline scripts.
  if (urlPath === "/plugin-frame.html") headers["Content-Security-Policy"] = PLUGIN_FRAME_CSP;
  if (urlPath.startsWith("/assets/")) {
    // Vite's build output: every file under assets/ is named by content
    // hash, so a deploy never changes one in place. Left at express's
    // max-age=0, Cloudflare caps it at its 4h browser TTL instead.
    headers["Cache-Control"] = "public, max-age=31536000, immutable";
  } else if (urlPath.startsWith("/plugins/")) {
    headers["Cache-Control"] = /-[A-Za-z0-9_-]{8,}\.(js|css)$/.test(urlPath)
      ? "public, max-age=31536000, immutable, no-transform"
      : "no-cache, no-transform";
  }
  return headers;
}
