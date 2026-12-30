// Presio on Cloudflare Workers: the same Express app as server/index.ts, behind
// a fetch handler. There is no database, file storage or live session here yet,
// so what needs them answers 501 (server/routes/unavailable.ts).

import { handleAsNodeRequest } from "cloudflare:node";
import { createServer } from "node:http";
import { createApp } from "../../server/app.js";
import { workerSite } from "./site.js";
import { serveStatic } from "./static.js";

/** Not a real port: only what ties the server to handleAsNodeRequest. */
const PORT = 3001;

createServer(createApp({ supabase: null, io: null, site: workerSite })).listen(PORT);

export default {
  async fetch(request: Request): Promise<Response> {
    // Nothing in front does this: there is no reverse proxy, and the zone's
    // "Always Use HTTPS" may be off. `wrangler dev` has an http: address.
    if (request.url.startsWith("http:") && process.env.PUBLIC_BASE_URLS?.startsWith("https:")) {
      return Response.redirect(request.url.replace("http:", "https:"), 308);
    }
    return (await serveStatic(request)) ?? handleAsNodeRequest(PORT, request);
  },
};
