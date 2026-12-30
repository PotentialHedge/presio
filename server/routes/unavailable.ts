import type express from "express";

const MESSAGE =
  "This version of Presio can't share decks, take uploads or sign you in yet. Decks kept in your own browser work.";

/** What needs the database, file storage or live sessions. */
const PATHS = ["/api/sessions", "/api/present", "/api/check", "/api/handouts", "/api/newsletter", "/socket.io"];

/**
 * Stands in for every route that needs a backend, on a server without one (see
 * AppDeps): a plain answer that it isn't there, rather than a failure that
 * reads as a bug or as a mistyped code.
 */
export function registerUnavailableRoutes(app: express.Express) {
  for (const path of PATHS) {
    app.use(path, (_req, res) => {
      res.status(501).json({ error: MESSAGE });
    });
  }
  app.all("/mcp", (_req, res) => {
    res.status(501).json({ jsonrpc: "2.0", error: { code: -32000, message: MESSAGE }, id: null });
  });
}
