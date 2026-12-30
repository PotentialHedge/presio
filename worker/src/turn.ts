// Uploads that are parsed in memory, one at a time. A Worker's 128 MB are shared
// by all the requests it is handling, and one request can't safely wait for
// another, so while one is running the next is told to come back.

import { MAX_AGENT_PDF_BYTES } from "../../shared/limits.js";

/** A turn whose end went unnoticed is over after this long; parsing takes well
 *  under a second. */
const TURN_MS = 10_000;
/** MCP messages below this carry no deck worth waiting for. */
const SMALL_MCP_BYTES = 1024 * 1024;
/** What a multipart request may add around the file. */
const FORM_BYTES = 1024 * 1024;

let takenAt = 0;

/** Whether this request sends a PDF to be parsed. */
function parsesPdf(request: Request, pathname: string): boolean {
  if (request.method !== "POST") return false;
  if (pathname === "/mcp") return !(Number(request.headers.get("Content-Length") ?? Infinity) < SMALL_MCP_BYTES);
  // The rest take a deck this way from scripts; the page's are streamed (files.ts).
  if (!request.headers.get("Content-Type")?.startsWith("multipart/")) return false;
  return /^\/api\/(present|check|sessions|sessions\/\w+\/(claim|pdf)|handouts|handouts\/\w+\/pdf)$/.test(pathname);
}

/** Runs `handle`, in turn if the request needs one. */
export async function inTurn(request: Request, handle: () => Promise<Response>): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (!parsesPdf(request, pathname)) return handle();

  if (Number(request.headers.get("Content-Length")) > MAX_AGENT_PDF_BYTES + FORM_BYTES) {
    return refuse(pathname, 413, `PDF exceeds the ${MAX_AGENT_PDF_BYTES / 1024 / 1024}MB limit`);
  }
  const now = Date.now();
  if (now - takenAt < TURN_MS) {
    return refuse(pathname, 503, "Busy with another upload. Try again in a moment.", { "Retry-After": "2" });
  }
  takenAt = now;
  try {
    return await handle();
  } finally {
    // Unless it ran out and someone else has it by now.
    if (takenAt === now) takenAt = 0;
  }
}

function refuse(pathname: string, status: number, error: string, headers?: Record<string, string>): Response {
  const body = pathname === "/mcp" ? { jsonrpc: "2.0", error: { code: -32000, message: error }, id: null } : { error };
  return Response.json(body, { status, headers });
}
