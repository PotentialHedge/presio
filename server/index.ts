import "dotenv/config"; // must come first: other modules read process.env as they load
import http from "http";
import { createAccounts } from "./accounts/index.js";
import { nodeAccountsConfig } from "./accounts/node.js";
import { openLocalDb } from "./local/db.js";
import { createLocalClient } from "./local/localClient.js";
import { createApp } from "./app.js";
import { nodeSite } from "./lib/nodeSite.js";
import { isLocalMode } from "./local/mode.js";
import { NodeLive } from "./live/node.js";
import { cleanupExpired } from "./lib/cleanup.js";

// Presio 3 kept everything in Supabase. Starting without it would look like an
// empty server, so say so instead.
if (process.env.SUPABASE_URL && !isLocalMode) {
  throw new Error("Supabase is no longer supported: see deploy/README.md to move to this version, or stay on Presio 3");
}

// Node would otherwise exit, ending every live session over one failed promise.
process.on("unhandledRejection", (err) => console.error("Unhandled rejection:", err));

const localDb = openLocalDb();
const db = createLocalClient(localDb.driver);
const accounts = process.env.PRESIO_AUTH === "on" ? createAccounts(nodeAccountsConfig(localDb)) : null;
const live = new NodeLive(db);
const server = http.createServer(createApp({ db, accounts, live, site: nodeSite }));
live.attach(server);

// --- Cleanup expired sessions (every hour) ---

const cleanup = () => cleanupExpired({ db, live });

// Run once at startup (the interval otherwise waits a full hour first), then
// hourly. Guard so a transient failure doesn't crash boot.
cleanup().catch((err) => console.error("Initial cleanup failed:", err));
setInterval(() => {
  cleanup().catch((err) => console.error("Cleanup failed:", err));
}, 60 * 60 * 1000);

// --- Start ---

const PORT = process.env.PORT || 3001;
server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
