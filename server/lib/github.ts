// Fetching a PDF from GitHub for POST /api/sessions/github, public or private.
//
// Private repositories are read as a GitHub App (GITHUB_APP_ID,
// GITHUB_APP_PRIVATE_KEY; see deploy/README.md). Its installation token can
// read every repo the app is installed on, whoever is asking, so the token
// alone authorizes nobody: openPrivatePdf() asks GitHub what the *signed-in
// user* may do in that repo and reads nothing from it until the answer is at
// least "read". Every way that can fail before then is the same "refused",
// because telling them apart would tell a stranger which private repos exist.
//
// This is not the open-ended SSRF surface lib/remotePdf.ts guards: requests
// start at github.com or api.github.com, and redirects are followed by hand to
// GitHub's own hosts only.

import { createPrivateKey, sign, type KeyObject } from "node:crypto";
import type { User } from "@supabase/supabase-js";
import type { GitHubPdfLink } from "../../shared/githubLink.js";
import { MAX_PDF_BYTES } from "../validation.js";

const API = "https://api.github.com";
const API_TIMEOUT_MS = 10_000;
const DOWNLOAD_TIMEOUT_MS = 60_000;
const MAX_REDIRECTS = 5;
// Each download is held in memory (up to MAX_PDF_BYTES) until it is stored.
const MAX_CONCURRENT_DOWNLOADS = 4;
// How many path segments a ref may span ("feature/x" is two). Each is a request.
const MAX_REF_SEGMENTS = 6;

export type GitHubFailure =
  /** Not installed, no such repo, or this user can't read it: never say which. */
  | "refused"
  /** The user can read the repo, but there is no such release or file. */
  | "missing"
  | "too_large"
  /** GitHub failed or couldn't be reached. */
  | "unavailable"
  | "busy";

export type GitHubPdf = { ok: true; buffer: Buffer } | { ok: false; reason: GitHubFailure };

const fail = (reason: GitHubFailure): GitHubPdf => ({ ok: false, reason });

// --- The app ---

export interface GitHubApp {
  id: string;
  key: KeyObject;
}

/**
 * The configured GitHub App, or null without one. The key is the PEM file
 * GitHub gives you, base64-encoded onto one line, or the PEM itself (newlines
 * may be written as \n).
 */
export function gitHubAppFromEnv(): GitHubApp | null {
  const id = process.env.GITHUB_APP_ID?.trim();
  const raw = process.env.GITHUB_APP_PRIVATE_KEY?.trim();
  if (!id || !raw) return null;
  const pem = raw.includes("-----BEGIN") ? raw.replace(/\\n/g, "\n") : Buffer.from(raw, "base64").toString("utf8");
  try {
    return { id, key: createPrivateKey(pem) };
  } catch {
    // The parse error could quote the key, so it isn't logged.
    console.error("GITHUB_APP_PRIVATE_KEY is not a private key: PDFs in private GitHub repositories are disabled");
    return null;
  }
}

/** The short-lived token the app identifies itself with to mint others. */
function appJwt(app: GitHubApp): string {
  const now = Math.floor(Date.now() / 1000);
  const part = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
  // Backdated a minute for clock drift, as GitHub advises; ten minutes is its limit.
  const body = `${part({ alg: "RS256", typ: "JWT" })}.${part({ iat: now - 60, exp: now + 540, iss: app.id })}`;
  return `${body}.${sign("RSA-SHA256", Buffer.from(body), app.key).toString("base64url")}`;
}

// --- The user ---

/**
 * The GitHub account behind a Presio login: its numeric id, which outlives a
 * rename (a freed login can be taken by somebody else). Null when this login
 * doesn't prove one.
 *
 * `user` must come from auth.getUser(accessToken), which verified the token.
 * The id is taken from `identities`, written by the auth server from GitHub's
 * own answer, and never from user_metadata, which users can edit themselves.
 *
 * The session itself must also have been started by OAuth. The auth server
 * links logins that share an email address, so an account can carry a GitHub
 * identity and still be entered with a password, possibly one set by somebody
 * who registered that address first.
 */
export function gitHubIdOf(user: User, accessToken: string): string | null {
  const identities = (user.identities ?? []).filter((i) => i.provider === "github");
  if (identities.length !== 1 || !/^\d+$/.test(identities[0].id)) return null;
  try {
    const claims = JSON.parse(Buffer.from(accessToken.split(".")[1], "base64url").toString("utf8")) as {
      amr?: { method?: string }[];
    };
    return claims.amr?.some((a) => a.method === "oauth") ? identities[0].id : null;
  } catch {
    return null;
  }
}

// --- Requests ---

/** GitHub couldn't answer (network, 5xx), as opposed to answering "no". */
class Unavailable extends Error {}

const apiHeaders = (token: string, accept = "application/vnd.github+json") => ({
  Accept: accept,
  Authorization: `Bearer ${token}`,
  "User-Agent": "Presio",
  "X-GitHub-Api-Version": "2022-11-28",
});

/**
 * One API call: its JSON, or null for any answer but success. Redirects count
 * as "no": they mean a renamed or moved repo, and the one checked has to be
 * the one read.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function api(path: string, token: string, body?: object): Promise<any | null> {
  let res: Response;
  try {
    res = await fetch(`${API}${path}`, {
      method: body ? "POST" : "GET",
      headers: apiHeaders(token),
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: "manual",
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
    if (res.ok) return await res.json();
    await res.body?.cancel();
  } catch {
    throw new Unavailable();
  }
  // 404 is an ordinary "no". The rest is our setup (bad key, missing
  // permission, rate limit), which the person asking can't be told about.
  if (res.status !== 404) console.warn(`GitHub answered ${res.status} to ${body ? "POST" : "GET"} ${path.replace(/\?.*/, "")}`);
  if (res.status >= 500) throw new Unavailable();
  return null;
}

const isGitHubHost = (host: string) =>
  host === "github.com" || host === "api.github.com" || host.endsWith(".githubusercontent.com");

/** Download a file, following redirects within GitHub, up to MAX_PDF_BYTES. */
async function download(start: string, headers: Record<string, string> = { "User-Agent": "Presio" }): Promise<GitHubPdf> {
  const signal = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
  let url = new URL(start);
  const { origin } = url;
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (url.protocol !== "https:" || url.port || !isGitHubHost(url.hostname)) return fail("unavailable");
      // The token is for the API only: the file hosts take a signed URL.
      const res = await fetch(url, { headers: url.origin === origin ? headers : {}, redirect: "manual", signal });
      if (res.ok) return await readCapped(res);
      await res.body?.cancel();
      const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
      if (!location) return fail(res.status === 404 ? "missing" : "unavailable");
      url = new URL(location, url);
    }
  } catch {
    // Timed out, dropped, or a malformed redirect.
  }
  return fail("unavailable");
}

async function readCapped(res: Response): Promise<GitHubPdf> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_PDF_BYTES) return fail("too_large"); // leaving the loop cancels the body
    chunks.push(chunk);
  }
  return { ok: true, buffer: Buffer.concat(chunks) };
}

let downloads = 0;

/** Runs one fetch within MAX_CONCURRENT_DOWNLOADS. */
async function limited(run: () => Promise<GitHubPdf>): Promise<GitHubPdf> {
  if (downloads >= MAX_CONCURRENT_DOWNLOADS) return fail("busy");
  downloads++;
  try {
    return await run();
  } catch (err) {
    if (err instanceof Unavailable) return fail("unavailable");
    throw err;
  } finally {
    downloads--;
  }
}

// --- Opening a link ---

/**
 * A release PDF as anyone on the internet gets it, with no credentials, so
 * what this returns is public by construction. "missing" covers private repos.
 */
export function openPublicPdf(link: GitHubPdfLink): Promise<GitHubPdf> {
  return limited(async () => {
    const pdf = await download(link.url);
    // A web page (a sign-in form, say) in place of the file.
    if (pdf.ok && !pdf.buffer.subarray(0, 1024).includes("%PDF-")) return fail("missing");
    return pdf;
  });
}

/** Whether GitHub says this account may read the repo `token` is scoped to. */
async function canRead(repo: string, gitHubId: string, token: string): Promise<boolean> {
  const account = await api(`/user/${gitHubId}`, token);
  if (String(account?.id) !== gitHubId || typeof account.login !== "string") return false;
  const access = await api(`${repo}/collaborators/${encodeURIComponent(account.login)}/permission`, token);
  // The answer names who it is about: a login that changed hands between the
  // two calls would be somebody else's permission.
  if (String(access?.user?.id) !== gitHubId) return false;
  return ["admin", "write", "read"].includes(access.permission);
}

/** The PDF behind `link`, if the GitHub account `gitHubId` can read its repo. */
export function openPrivatePdf(app: GitHubApp, link: GitHubPdfLink, gitHubId: string): Promise<GitHubPdf> {
  return limited(async () => {
    const repo = `/repos/${link.owner}/${link.repo}`;
    const installation = await api(`${repo}/installation`, appJwt(app));
    if (!installation?.id) return fail("refused");
    // Narrowed to this repo and to reading, so a mistake below can't reach another.
    const minted = await api(`/app/installations/${installation.id}/access_tokens`, appJwt(app), {
      repositories: [link.repo],
      permissions: { contents: "read", metadata: "read" },
    });
    const token = minted?.token;
    if (typeof token !== "string") return fail("refused");
    if (!(await canRead(repo, gitHubId, token))) return fail("refused");

    return link.kind === "release" ? releaseAsset(repo, link.tag, link.file, token) : repoFile(repo, link.refAndPath, token);
  });
}

async function releaseAsset(repo: string, tag: string | null, file: string, token: string): Promise<GitHubPdf> {
  const release = await api(`${repo}/releases/${tag === null ? "latest" : `tags/${encodeURIComponent(tag)}`}`, token);
  const asset = (release?.assets as { id: number; name: string }[] | undefined)?.find((a) => a.name === file);
  if (!asset) return fail("missing");
  return download(`${API}${repo}/releases/assets/${asset.id}`, apiHeaders(token, "application/octet-stream"));
}

/** Tries each place the ref could end, shortest first ("main", then "main/decks"). */
async function repoFile(repo: string, refAndPath: string[], token: string): Promise<GitHubPdf> {
  const headers = apiHeaders(token, "application/vnd.github.raw+json");
  for (let n = 1; n < refAndPath.length && n <= MAX_REF_SEGMENTS; n++) {
    const path = refAndPath.slice(n).map(encodeURIComponent).join("/");
    const ref = encodeURIComponent(refAndPath.slice(0, n).join("/"));
    const pdf = await download(`${API}${repo}/contents/${path}?ref=${ref}`, headers);
    if (pdf.ok || pdf.reason !== "missing") return pdf;
  }
  return fail("missing");
}
