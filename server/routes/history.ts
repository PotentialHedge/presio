import express from "express";
import type { Db } from "../local/sqlClient.js";
import { safeEqual } from "../auth.js";
import { MAX_BLOB_BYTES, SHA256_RE } from "../live/historyStore.js";
import { SESSION_ID_RE } from "../live/path.js";
import type { Live } from "../live/types.js";

// Blobs for plugin histories (presio.history): content-addressed bytes too big
// for a plugin message — snapshots, images. They travel over HTTP, not the
// session's socket, so a big one never holds up slide changes or the laser.
//
// The controller uploads (its token, like every presenter-side write); anyone
// with the session's code may download, as they may its PDF. A blob's URL is
// its hash, so it never changes and caches forever.

export function registerHistoryRoutes(app: express.Express, { db, live }: { db: Db; live: Live }) {
  app.put(
    "/api/sessions/:id/blobs/:sha",
    express.raw({ type: () => true, limit: MAX_BLOB_BYTES }),
    async (req, res) => {
      const { id, sha } = req.params;
      if (!SESSION_ID_RE.test(id) || !SHA256_RE.test(sha)) {
        res.status(400).json({ error: "Bad blob address" });
        return;
      }
      const { data } = await db.from("sessions").select("controller_token").eq("id", id).neq("status", "expired").single();
      if (!data) {
        res.status(404).json({ error: "Session not found" });
        return;
      }
      if (!safeEqual(req.get("x-controller-token") || "", data.controller_token)) {
        res.status(403).json({ error: "Not authorized" });
        return;
      }
      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      try {
        const kept = await live.putBlob(id, sha, body);
        res.status("error" in kept ? 422 : 200).json(kept);
      } catch (err) {
        console.warn("Blob upload failed:", err);
        res.status(500).json({ error: "Couldn't store the blob" });
      }
    }
  );

  app.get("/api/sessions/:id/blobs/:sha", async (req, res) => {
    const { id, sha } = req.params;
    if (!SESSION_ID_RE.test(id) || !SHA256_RE.test(sha)) {
      res.status(400).json({ error: "Bad blob address" });
      return;
    }
    const { data } = await db.from("sessions").select("id").eq("id", id).neq("status", "expired").single();
    let bytes: Uint8Array | null = null;
    try {
      if (data) bytes = await live.getBlob(id, sha);
    } catch (err) {
      console.warn("Blob download failed:", err);
      res.status(500).json({ error: "Couldn't read the blob" });
      return;
    }
    if (!bytes) {
      // Maybe not uploaded yet: say so without letting anything cache it.
      res.setHeader("Cache-Control", "no-store");
      res.status(404).json({ error: "No such blob" });
      return;
    }
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    res.send(Buffer.from(bytes));
  });
}
