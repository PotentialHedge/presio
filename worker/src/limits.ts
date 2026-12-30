// How often one visitor may do what could be abused, counted by Cloudflare per
// location and roughly, which is enough to slow someone down. Signing in has its
// own limits (server/accounts/). The numbers are in wrangler.jsonc.

import { env } from "cloudflare:workers";

type Limit = "CODES" | "GUESSES" | "UPLOADS";

/** What a request counts as, or null. */
function limitOf(method: string, path: string): Limit | null {
  // The nearest live code to a wrong one, and the passphrase of a deck: a guess
  // tells a lot more here.
  if (/^\/api\/sessions\/[^/]+\/(similar|auth)$/.test(path)) return "GUESSES";
  if (method === "POST" && /^(\/mcp|\/api\/(present|check|uploads|handouts(\/uploads)?|newsletter|(sessions|handouts)\/[^/]+\/uploads))$/.test(path)) return "UPLOADS";
  if (method === "POST" && /^\/api\/sessions(\/external)?$/.test(path)) return "UPLOADS";
  // Anything that says whether a code exists. A whole hall may be behind one
  // address, all of them joining at once, so this is generous.
  if (/^\/api\/(live|sessions|handouts)\/[^/]+/.test(path)) return "CODES";
  return null;
}

/** Who is asking. Someone with IPv6 has a whole /64 to themselves. */
function visitorOf(request: Request): string {
  const ip = request.headers.get("cf-connecting-ip") ?? "";
  if (!ip.includes(":")) return ip;
  const [head, tail] = ip.split("::");
  const groups = head.split(":");
  if (tail !== undefined) while (groups.length < 4) groups.push("0");
  return groups.slice(0, 4).join(":");
}

/** The refusal for a visitor who does something too often, or null. */
export async function tooOften(request: Request): Promise<Response | null> {
  // Express answers in any case and with a slash at the end too.
  const path = new URL(request.url).pathname.toLowerCase().replace(/\/+$/, "");
  const limit = limitOf(request.method, path);
  if (!limit) return null;
  const { success } = await env[limit].limit({ key: visitorOf(request) });
  if (success) return null;
  return Response.json({ error: "Too many requests. Wait a minute, then try again." }, { status: 429, headers: { "Retry-After": "60" } });
}
