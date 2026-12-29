import { loadPdf } from "./pdf";
import { stashOpenedPdf } from "./deckHandoff";
import { setSessionAuth } from "@/lib/utils";
import { parseGitHubPdfLink } from "@shared/githubLink";

const LOAD_ERROR =
  "Couldn't load a PDF from that URL. Use a direct, public HTTPS link that allows cross-origin access (e.g. a GitHub raw or Pages URL).";

export interface ExternalPdfMeta {
  url: string;
  filename: string;
  totalSlides: number;
}

// Rewrite "viewer" URLs to a directly-fetchable, CORS-friendly raw URL.
// GitHub's blob/raw page URLs serve HTML, not the file; raw.githubusercontent.com
// serves the bytes with `access-control-allow-origin: *`.
//   https://github.com/<owner>/<repo>/blob/<ref>/<path>
//     -> https://raw.githubusercontent.com/<owner>/<repo>/<ref>/<path>
function normalizePdfUrl(url: URL): URL {
  if (url.hostname === "github.com") {
    const parts = url.pathname.split("/").filter(Boolean);
    // [owner, repo, "blob"|"raw", ref, ...path]
    if ((parts[2] === "blob" || parts[2] === "raw") && parts.length >= 5) {
      const [owner, repo, , ...rest] = parts;
      return new URL(`https://raw.githubusercontent.com/${owner}/${repo}/${rest.join("/")}`);
    }
  }
  return url;
}

// Fetch + parse an externally-hosted PDF to validate it loads (CORS + content)
// and read its page count and a display name. Throws a user-friendly error on
// any failure so callers can surface it directly.
export async function loadExternalPdfMeta(rawUrl: string): Promise<ExternalPdfMeta> {
  let url: URL;
  try {
    url = normalizePdfUrl(new URL(rawUrl.trim()));
  } catch {
    throw new Error("Enter a valid URL.");
  }
  if (url.protocol !== "https:") {
    throw new Error("The URL must start with https://");
  }

  let totalSlides: number;
  let doc;
  try {
    doc = await loadPdf(url.href);
    totalSlides = doc.numPages;
  } catch (e) {
    // Surface the real cause (CORS, 404, parse error, iOS range bug) for
    // debugging; the user still gets the friendly, actionable message.
    console.error("[present] failed to load external PDF:", e);
    throw new Error(LOAD_ERROR, { cause: e });
  }

  // Derive a display name from the last path segment, stripping a .pdf suffix.
  const lastSegment = decodeURIComponent(url.pathname.split("/").filter(Boolean).pop() ?? "");
  const filename = lastSegment.replace(/\.pdf$/i, "") || "Presentation";

  stashOpenedPdf(url.href, { pdf: doc, filename, totalSlides });

  return { url: url.href, filename, totalSlides };
}

// Store the controller token so the creator keeps control of the session, using
// the same localStorage shape as synced/claimed sessions.
function rememberToken(id: string, controllerToken?: string, passphrase?: string) {
  if (!controllerToken) return;
  setSessionAuth(id, { controllerToken, passphrase });
}

// Create a new shareable session backed by an externally-hosted PDF. Returns the
// new session id. Sends the access token when provided so a logged-in creator
// owns the session, but login is not required.
export async function createExternalSession(
  meta: ExternalPdfMeta,
  accessToken?: string
): Promise<string> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  const res = await fetch("/api/sessions/external", {
    method: "POST",
    headers,
    body: JSON.stringify({ url: meta.url, filename: meta.filename, total_slides: meta.totalSlides }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || "Failed to create session");
  }
  const data = await res.json();
  rememberToken(data.id, data.controllerToken, data.passphrase);
  return data.id as string;
}

/** Why a GitHub link didn't open, with the server's code for what would help. */
export class GitHubLinkError extends Error {
  code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.name = "GitHubLinkError";
    this.code = code;
  }
}

export interface OpenedLink {
  id: string;
  /** The link's presentation from last time, whose PDF may have changed. */
  continued: boolean;
  /** …and it starts over: what plugins kept for its deck no longer applies. */
  reset?: boolean;
}

// Have the server fetch a PDF from GitHub and host it for this presentation.
async function createGitHubSession(url: string, accessToken?: string): Promise<OpenedLink> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  const res = await fetch("/api/sessions/github", { method: "POST", headers, body: JSON.stringify({ url }) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new GitHubLinkError(data.error || "Failed to open the PDF", data.code);
  rememberToken(data.id, data.controllerToken, data.passphrase);
  return { id: data.id, continued: !!data.continued, reset: !!data.reset };
}

/**
 * Start (or continue) a presentation from a link. The browser loads the PDF
 * itself wherever it can, which needs no login. Two kinds of GitHub link go
 * through the server instead: release assets, which GitHub serves without the
 * CORS headers a browser needs, and files that turn out not to be public.
 */
export async function openPdfLink(link: string, accessToken?: string): Promise<OpenedLink> {
  const gitHub = parseGitHubPdfLink(link);
  if (gitHub?.kind === "release") return createGitHubSession(link, accessToken);

  let meta: ExternalPdfMeta;
  try {
    meta = await loadExternalPdfMeta(link);
  } catch (e) {
    if (!gitHub) throw e;
    try {
      return await createGitHubSession(link, accessToken);
    } catch (viaServer) {
      // No private repos on this server: the first error is the useful one.
      if (viaServer instanceof GitHubLinkError && viaServer.code === "not_configured") throw e;
      throw viaServer;
    }
  }
  return { id: await createExternalSession(meta, accessToken), continued: false };
}
