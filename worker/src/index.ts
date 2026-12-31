// Presio on Cloudflare Workers: the same Express app as server/index.ts, behind
// a fetch handler, with D1 and R2 for storage and a Durable Object per live
// session.

import "../../server/lib/bundled.js";
import { handleAsNodeRequest } from "cloudflare:node";
import { waitUntil } from "cloudflare:workers";
import { createServer } from "node:http";
import { createApp } from "../../server/app.js";
import { cleanupExpired } from "../../server/lib/cleanup.js";
import { workerSite } from "./site.js";
import { accounts } from "./accounts.js";
import { backUp } from "./backup.js";
import { serveFile, takeUpload } from "./files.js";
import { tooOften } from "./limits.js";
import { connectLive, live } from "./live.js";
import { serveStatic } from "./static.js";
import { storage } from "./storage.js";
import { inTurn } from "./turn.js";

export { SessionRoom } from "./room.js";

/** Not a real port: only what ties the server to handleAsNodeRequest. */
const PORT = 3001;

createServer(createApp({ db: storage, accounts, live, site: workerSite, background: (work) => waitUntil(work) })).listen(PORT);

export default {
  async fetch(request: Request): Promise<Response> {
    // Nothing in front does this: there is no reverse proxy, and the zone's
    // "Always Use HTTPS" may be off. `wrangler dev` has an http: address.
    if (request.url.startsWith("http:") && process.env.PUBLIC_BASE_URLS?.startsWith("https:")) {
      return Response.redirect(request.url.replace("http:", "https:"), 308);
    }
    return (await tooOften(request)) ?? (await connectLive(request)) ?? (await takeUpload(request)) ?? (await serveFile(request)) ?? (await serveStatic(request)) ?? inTurn(request, () => handleAsNodeRequest(PORT, request));
  },

  async scheduled({ cron }: { cron: string }): Promise<void> {
    if (cron === process.env.BACKUP_CRON) await backUp();
    else await cleanupExpired({ db: storage, live });
  },
};
