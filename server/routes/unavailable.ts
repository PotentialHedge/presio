import type express from "express";

const MESSAGE =
  "This version of Presio can't share decks or sign you in yet. Decks kept in your own browser work.";

/**
 * Stands in for the routes that share a deck or belong to an account, on a server
 * without live sessions (see AppDeps): a plain answer that they aren't there,
 * rather than a failure that reads as a bug. Registered before the real ones.
 */
export function registerUnavailableRoutes(app: express.Express) {
  const unavailable: express.RequestHandler = (_req, res) => {
    res.status(501).json({ error: MESSAGE });
  };
  app.post(["/api/sessions", "/api/sessions/external", "/api/sessions/:id/claim"], unavailable);
  app.get("/api/sessions/mine", unavailable);
  app.use(["/api/handouts", "/api/newsletter", "/socket.io"], unavailable);
}
