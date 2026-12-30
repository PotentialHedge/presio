// The decks and handouts in R2, at /files/. Answered before Express, which on
// Workers drops the Content-Length that pdf.js needs to load slides by range.

import { env } from "cloudflare:workers";
import { FILE_CACHE, isPublicFile } from "../../server/lib/site.js";

const PREFIX = "/files/";

/** The stored file this request asks for, or null when it isn't for one. */
export async function serveFile(request: Request): Promise<Response | null> {
  const { pathname } = new URL(request.url);
  if (!pathname.startsWith(PREFIX)) return null;
  const path = pathname.slice(PREFIX.length);
  const missing = () => Response.json({ error: "Not found" }, { status: 404 });
  if (!isPublicFile(path)) return missing();
  if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });

  const headers = new Headers({
    "Accept-Ranges": "bytes",
    "Cache-Control": FILE_CACHE,
    "Content-Type": "application/pdf",
    "Cross-Origin-Resource-Policy": "same-origin",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex",
  });
  if (request.method === "HEAD") {
    const file = await env.FILES.head(path);
    if (!file) return missing();
    headers.set("ETag", file.httpEtag);
    headers.set("Content-Length", String(file.size));
    return new Response(null, { headers });
  }

  let file;
  try {
    file = await env.FILES.get(path, { range: request.headers });
  } catch {
    // R2 refuses a range that lies outside the file.
    const size = (await env.FILES.head(path))?.size;
    return size === undefined ? missing() : new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
  }
  if (!file) return missing();
  headers.set("ETag", file.httpEtag);
  const { offset = 0, length = file.size - offset } = file.range ?? {};
  const partial = request.headers.has("Range") && length < file.size;
  headers.set("Content-Length", String(length));
  if (partial) headers.set("Content-Range", `bytes ${offset}-${offset + length - 1}/${file.size}`);
  return new Response(file.body, { status: partial ? 206 : 200, headers });
}
