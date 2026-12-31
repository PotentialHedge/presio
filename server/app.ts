import { Readable } from "node:stream";
import express from "express";
import cors from "cors";
import type { Db } from "./local/sqlClient.js";
import { currentUser, type Accounts } from "./auth.js";
import { getAllowedOrigins, securityHeaders } from "./security.js";
import { canonicalBaseUrl, originPair } from "./lib/baseUrl.js";
import { receiveUpload } from "./lib/receiveDeck.js";
import type { Site } from "./lib/site.js";
import { isLocalMode } from "./local/mode.js";
import { registerSessionRoutes } from "./routes/sessions/index.js";
import { registerHistoryRoutes } from "./routes/history.js";
import { registerNewsletterRoutes } from "./routes/newsletter.js";
import { registerCheckRoute } from "./routes/check.js";
import { registerLanAddressRoute } from "./routes/lanAddress.js";
import { registerAgentDocRoutes } from "./routes/agentDocs.js";
import { registerMcpRoutes } from "./routes/mcp.js";
import { registerPluginRoutes } from "./routes/plugins.js";
import { registerHandoutRoutes } from "./routes/handouts.js";
import type { Live } from "./live/types.js";
import { APP_VERSION, isTestSite } from "./version.js";
import { MAX_MCP_PDF_BYTES } from "../shared/limits.js";
import { PROTOCOL } from "../shared/protocol.js";

export interface AppDeps {
  db: Db;
  accounts: Accounts | null;
  live: Live;
  site: Site;
  /** Keeps work going after the response, where the platform would stop it (Workers). */
  background?: (work: Promise<unknown>) => void;
}

export function createApp({ db, accounts, live, site, background }: AppDeps): express.Express {
  const app = express();
  app.locals.accounts = accounts; // Read by auth.ts.
  app.locals.background = background; // Read by lib/analytics.ts.

  // Exactly one reverse-proxy hop (Traefik) sits in front in production, so
  // trust one level of X-Forwarded-*. This is what makes `req.protocol` report
  // the scheme the *browser* used rather than the plain HTTP of the last hop —
  // baseUrl() falls back to it when no public origin is configured, so without
  // this every generated link would come out `http://` on a deployment relying
  // on that fallback. Trusting more hops would let a client dictate those
  // headers itself. Local mode has no proxy in front, so set TRUST_PROXY=false
  // there.
  app.set("trust proxy", process.env.TRUST_PROXY === "false" ? false : 1);

  const allowedOrigins = getAllowedOrigins();
  // Development and local/LAN use have no fixed origin to configure ahead of
  // time — the client can be reached as localhost, a LAN IP, or a hostname
  // (e.g. `npm run dev` viewed from a phone/tablet on the same network), none
  // of which are known at startup. Accept any origin unless ALLOWED_ORIGIN was
  // set explicitly (which still takes priority).
  const devOrLocal = process.env.NODE_ENV === "development" || (isLocalMode && !accounts);
  const corsOrigin: cors.CorsOptions["origin"] =
    !allowedOrigins.length && devOrLocal
      ? true
      : (origin, callback) => {
          // No Origin header => same-origin / non-browser client (curl, server-to-server).
          if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
          // Deny by omitting the CORS headers rather than by erroring: the
          // browser blocks the response either way, but an Error here would
          // travel to the error handler as an unhandled 500 in the log.
          // Any stray page on the internet can point a fetch at us, so
          // that is unactionable noise, not a fault of ours.
          callback(null, false);
        };

  app.use(securityHeaders());
  app.use(cors({ origin: corsOrigin }));

  if (isTestSite) {
    app.use((_req, res, next) => {
      res.setHeader("X-Robots-Tag", "noindex");
      next();
    });
  }

  // There is deliberately no HTTP rate limiter here. Rate limiting belongs at
  // the edge: the app used to key one on `req.ip`, but with Cloudflare and then
  // Traefik in front, that address is the Cloudflare edge — so every visitor
  // behind a given edge shared one budget and a single busy user could throttle
  // strangers. The real client address only ever arrives in `Cf-Connecting-Ip`,
  // which is an ordinary spoofable header, so trusting it here would only be
  // sound because the origin refuses non-Cloudflare traffic — i.e. the edge is
  // already the enforcement point. Limiting there instead of here is both
  // correct per-visitor and one moving part fewer.
  //
  // Deployments that do NOT sit behind Cloudflare (self-hosted per
  // deploy/README.md, or PRESIO_MODE=local) therefore have no HTTP rate
  // limiting of their own — put it on whatever proxy or CDN fronts them.
  // Note this is not brute-force protection either way: the shared-control
  // passphrase is 8 characters over a 32-symbol alphabet (~2^40), and live
  // presenting (slide changes, laser, drawing) runs over a WebSocket rather than
  // HTTP, so it never passed through the limiter at all — see live/room.ts.

  // Reads its own request bodies, so it comes before the parsers.
  if (accounts) {
    app.all("/api/auth/*path", accounts.handler);
    // For scripts, which can't pass the bot check on signing in.
    app.post("/api/account/token", async (req, res) => {
      const user = await currentUser(req);
      if (!user) {
        res.status(401).json({ error: "Authentication required" });
        return;
      }
      res.setHeader("Cache-Control", "no-store");
      res.json({ token: await accounts.createToken(user.id) });
    });
  }

  // The same: a deck from the page, streamed to storage (lib/receiveDeck.ts). A
  // Worker answers these itself, before Express.
  app.put("/api/uploads/:id", async (req, res) => {
    const { status, error } = await receiveUpload(db, req.params.id, Readable.toWeb(req) as ReadableStream<Uint8Array>, req.get("content-length"));
    // Whatever wasn't read would otherwise be taken for the next request.
    if (error) res.setHeader("Connection", "close");
    res.status(status).json(error ? { error } : { ok: true });
  });

  // The MCP tools (present_pdf / check_pdf) take the PDF base64-encoded inside
  // the JSON-RPC body, so /mcp needs room for MAX_MCP_PDF_BYTES — base64
  // inflates by 4/3 — and the rest of the message.
  // Under express.json()'s 100kb default anything past ~75kB of PDF failed with
  // an HTML PayloadTooLargeError page, which MCP clients can't even parse as a
  // JSON-RPC error. Mounted before the global parser so it wins for this path.
  app.use("/mcp", express.json({ limit: Math.ceil((MAX_MCP_PDF_BYTES * 4) / 3) + 64 * 1024 }));
  app.use(express.json());

  // Body-parser failures (oversized payload, malformed JSON) otherwise fall
  // through to Express's default handler, which renders an HTML error page — a
  // parse error for the JSON-RPC and REST clients these paths exist for. Sits
  // directly after the parsers so it only sees their errors.
  app.use((err: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
    const status = (err as { status?: number })?.status;
    if (!status || status < 400 || status >= 500) return next(err);
    const message = status === 413 ? "Request body too large" : "Malformed request body";
    if (req.path === "/mcp") {
      res.status(status).json({ jsonrpc: "2.0", error: { code: -32600, message }, id: null });
      return;
    }
    res.status(status).json({ error: message });
  });

  // Liveness probe for uptime monitoring (Uptime Kuma). Outside /api so a probe
  // never counts against anything the edge meters, and intentionally cheap — it
  // doesn't touch the DB.
  app.get("/healthz", (_req, res) => {
    // `version` is here rather than on its own route so that the one URL
    // people already curl when a self-hosted deployment misbehaves also
    // answers "which build is this?". `protocol` tells open tabs whether they
    // still fit this server (client/src/lib/protocol.ts).
    res.json({ status: "ok", uptime: process.uptime(), version: APP_VERSION, protocol: PROTOCOL });
  });

  // For windows to work out the server's clock by (client/src/lib/clock.ts).
  app.get("/api/time", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({ serverTime: Date.now() });
  });

  // Live agent discovery docs (host-aware). Before static/SPA so they aren't
  // swallowed by index.html.
  registerAgentDocRoutes(app, site);

  registerSessionRoutes(app, { db, live });
  registerHandoutRoutes(app, db);
  registerHistoryRoutes(app, { db, live });
  registerNewsletterRoutes(app, db);
  registerCheckRoute(app);
  registerMcpRoutes(app, db, { live, site });
  // Local/dev only: lets share surfaces resolve this machine's LAN address
  // instead of asking the presenter to type it (see lib/lanAddress.ts).
  registerLanAddressRoute(app, { enabled: devOrLocal });
  registerPluginRoutes(app);

  // Unknown API paths must 404 as JSON — falling through to the SPA catch-all
  // returns index.html with a 200, which masks client bugs as parse errors.
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  // Same for /.well-known: agent discovery scanners probe many protocols
  // (A2A, ACP, UCP, …) we don't implement; index.html with a 200 reads as a
  // corrupt discovery document, a 404 reads as "not supported".
  app.use("/.well-known", (_req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  // --- Serve client in production ---

  site.mount?.(app);

  // A schema that doesn't exist, rather than the SPA's index.html.
  app.use("/schema", (_req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  // A missing build asset is a stale client asking for an old hash. index.html
  // with a 200 would make the browser fail it as a module parse error instead
  // of a plain 404.
  app.use("/assets", (_req, res) => {
    res.status(404).type("text/plain").send("Not found");
  });

  // Pages with a markdown mirror advertise it via rel="alternate".
  const MD_MIRRORS: Record<string, string> = {
    "/": "/index.md",
    "/check": "/check.md",
  };

  // Serve the SPA shell with a per-request canonical URL and og:url so every
  // route carries correct metadata without the client rendering it.
  app.get("*path", async (req, res) => {
    // A markdown path reaching the SPA catch-all means the mirror doesn't
    // exist; the HTML shell with a 200 would read as a broken mirror.
    if (req.path.endsWith(".md")) {
      res.status(404).type("text/plain").send("Not found");
      return;
    }
    const base = canonicalBaseUrl(req);
    const url = `${base}${req.path === "/" ? "/" : req.path}`.replace(
      /[<>"&]/g,
      (c) => ({ "<": "%3C", ">": "%3E", '"': "%22", "&": "&amp;" })[c] as string
    );
    let tags = `<link rel="canonical" href="${url}" />\n  <meta property="og:url" content="${url}" />`;
    // Which origin serves the app and which the audience (lib/origins.ts on
    // the client). Viewer pages are the audience's, not content to index.
    const origins = originPair(req);
    const attr = (v: string) => v.replace(/[<>"&]/g, "");
    tags += `\n  <meta name="presio-app-origin" content="${attr(origins.app)}" />`;
    if (origins.viewer) tags += `\n  <meta name="presio-viewer-origin" content="${attr(origins.viewer)}" />`;
    // Handouts are someone's slides, shared by link: not for search either.
    if (origins.onViewer || req.path.startsWith("/h/")) res.setHeader("X-Robots-Tag", "noindex");
    const mirror = MD_MIRRORS[req.path];
    if (mirror) tags += `\n  <link rel="alternate" type="text/markdown" href="${base}${mirror}" />`;
    // Read by client/src/lib/siteMode.ts.
    if (isTestSite) tags += `\n  <meta name="presio-test-site" content="true" />`;
    if (accounts) {
      const offers = ["on", accounts.github && "github", accounts.signUp && "signup"].filter(Boolean).join(" ");
      tags += `\n  <meta name="presio-accounts" content="${offers}" />`;
      if (accounts.turnstileSiteKey) tags += `\n  <meta name="presio-turnstile" content="${attr(accounts.turnstileSiteKey)}" />`;
    }
    const indexHtml = await site.indexHtml();
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.send(indexHtml.replace("</head>", `${tags}\n</head>`));
  });

  // Anything a route throws (Express 5 forwards async rejections here) ends as
  // JSON, never Express's default HTML page: every caller of these paths is a
  // client that parses the body. Routes answer the errors they expect
  // themselves; this is for the ones they don't.
  app.use((err: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
    console.error(`${req.method} ${req.path} failed:`, err);
    // Too late for a status: let Express close the connection.
    if (res.headersSent) return next(err);
    if (req.path === "/mcp") {
      res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null });
      return;
    }
    res.status(500).json({ error: "Internal server error" });
  });

  return app;
}
