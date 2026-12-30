import "dotenv/config"; // must come first: other modules read process.env as they load
import http from "http";
import { Server } from "socket.io";
import { supabase } from "./supabase.js";
import { createApp } from "./app.js";
import { nodeSite } from "./lib/nodeSite.js";
import { getAllowedOrigins } from "./security.js";
import { isLocalMode } from "./local/mode.js";
import { registerSocketHandlers, createSocketState } from "./socket/index.js";
import { cleanupExpired } from "./lib/cleanup.js";

// Node would otherwise exit, ending every live session over one failed promise.
process.on("unhandledRejection", (err) => console.error("Unhandled rejection:", err));

const allowedOrigins = getAllowedOrigins();
// See app.ts's corsOrigin: development and local/LAN use have no fixed origin
// to allow ahead of time, so accept any unless ALLOWED_ORIGIN was set explicitly.
const devOrLocal = process.env.NODE_ENV === "development" || isLocalMode;
const io = new Server({
  cors: { origin: allowedOrigins.length ? allowedOrigins : devOrLocal ? true : false },
});

const socketState = createSocketState();
const app = createApp({ supabase, io, socketState, site: nodeSite });
const server = http.createServer(app);
io.attach(server);

registerSocketHandlers(io, supabase, socketState);

// --- Cleanup expired sessions (every hour) ---

const cleanup = () => cleanupExpired({ supabase, io, socketState });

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
