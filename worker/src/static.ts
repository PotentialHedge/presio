// Static files, answered before Express: through Express on Workers a reply
// loses its Content-Length, and Workers' own file serving has no byte ranges,
// without which Safari won't play the homepage videos.

import { env } from "cloudflare:workers";
import { staticFileHeaders } from "../../server/lib/site.js";
import { securityHeaders } from "../../server/security.js";
import { isTestSite } from "../../server/version.js";

/** What helmet sets on every reply, collected once from the middleware itself. */
const appHeaders = (() => {
  const headers: Record<string, string> = {};
  const res = {
    setHeader: (name: string, value: string) => { headers[name] = value; },
    removeHeader: () => {},
  };
  const next = (err?: unknown) => { if (err) throw err; };
  securityHeaders()({} as never, res as never, next);
  if (isTestSite) headers["X-Robots-Tag"] = "noindex";
  return headers;
})();

/** Paths that are never files, so they skip the lookup. */
const NOT_FILES = /^\/($|index\.html$|(api|mcp|s|h|start|\.well-known|socket\.io)(\/|$))/;

/** One `bytes=` range of a file `size` long: undefined when there is none to
 *  honour, null when it lies outside the file. */
function parseRange(header: string | null, size: number): { start: number; end: number } | null | undefined {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? "");
  if (!match || (!match[1] && !match[2])) return undefined;
  const start = match[1] ? Number(match[1]) : Math.max(size - Number(match[2]), 0);
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (match[1] && match[2] && Number(match[2]) < start) return undefined;
  return start < size && start <= end ? { start, end } : null;
}

/** The file this request asks for, or null when it isn't one. */
export async function serveStatic(request: Request): Promise<Response | null> {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  const { pathname } = new URL(request.url);
  if (NOT_FILES.test(pathname)) return null;

  const file = await env.ASSETS.fetch(request);
  if (!file.ok && file.status !== 304) {
    await file.body?.cancel();
    return null;
  }
  const headers = new Headers(file.headers);
  for (const [name, value] of Object.entries({ ...appHeaders, ...staticFileHeaders(pathname) })) {
    headers.set(name, value);
  }
  headers.set("Accept-Ranges", "bytes");

  const ifRange = request.headers.get("If-Range");
  if (file.status === 200 && request.method === "GET" && request.headers.has("Range") &&
      (!ifRange || ifRange === file.headers.get("ETag"))) {
    const bytes = await file.arrayBuffer();
    const range = parseRange(request.headers.get("Range"), bytes.byteLength);
    if (range === null) {
      headers.set("Content-Range", `bytes */${bytes.byteLength}`);
      return new Response(null, { status: 416, headers });
    }
    if (range) {
      headers.set("Content-Range", `bytes ${range.start}-${range.end}/${bytes.byteLength}`);
      headers.set("Content-Length", String(range.end - range.start + 1));
      return new Response(bytes.slice(range.start, range.end + 1), { status: 206, headers });
    }
    return new Response(bytes, { headers });
  }
  return new Response(file.body, { status: file.status, headers });
}
