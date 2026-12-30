// A session's deck: what a viewer loads (GET /api/sessions/:id), and the
// controller replacing it — new bytes for a hosted deck, or a republish at
// the source of a URL-backed one.

import type express from "express";
import { isValidTotalSlides } from "../../validation.js";
import { fetchRemotePdfMeta } from "../../lib/remotePdf.js";
import { offerUpload, receivedDeck } from "../../lib/receiveDeck.js";
import { clampSlide, replaceHostedPdf } from "../../lib/hostedDeck.js";
import { deckUrl } from "../../lib/deckFiles.js";
import { loadControlledSession } from "../../lib/sessionAccess.js";
import { likelyIntendedCode } from "../../lib/codeTypos.js";
import { deckForm, deckTitle } from "../../lib/upload.js";
import type { RouteDeps } from "./index.js";

/** How long after an ended session's start a new one still counts as its continuation. */
const SUCCESSOR_WINDOW_MS = 12 * 60 * 60 * 1000;

export function registerDeckRoutes(app: express.Express, { db, live }: RouteDeps) {
  // Replace a synced presentation's PDF in place, keeping its id, code,
  // controller token and passphrase. Two callers:
  //
  //   - Notes editing re-uploads the same document with an embedded sidecar
  //     written by the client. No filename field → nobody reloads.
  //   - A deck replacement sends `filename`. The row's filename/slide count
  //     follow the new document, the current slide is clamped into range,
  //     what plugins retained for the old deck is dropped (drawings, keyed by
  //     slide number), and everyone in the room gets `deck_updated` so they
  //     reload the new bytes live.
  //
  // Authorized either by the controller token — the same model as ending a
  // session, so an anonymous presenter (and later agents/CLIs) can rewrite
  // the deck they control — or, in hosted mode, by the logged-in owner.
  const loadHosted = async (req: express.Request, res: express.Response) => {
    const row = await loadControlledSession(
      db, req, res,
      "id, local, pdf_path, pdf_url, user_id, controller_token, filename, current_slide",
      { owner: true },
    );
    if (!row) return null;
    if (row.local || !row.pdf_path) {
      res.status(400).json({ error: "This presentation's PDF is not hosted on the server" });
      return null;
    }
    return row;
  };

  // The upload for it (lib/receiveDeck.ts).
  app.post("/api/sessions/:id/uploads", async (req, res) => {
    if (await loadHosted(req, res)) await offerUpload(db, res);
  });

  app.post("/api/sessions/:id/pdf", deckForm, async (req, res) => {
    const row = await loadHosted(req, res);
    if (!row) return;
    const deck = await receivedDeck(db, req);
    if (!deck.ok) {
      res.status(deck.status).json({ error: deck.error });
      return;
    }
    const { totalSlides, path } = deck;
    const filename = deckTitle(typeof req.body.filename === "string" ? req.body.filename : "");

    const result = await replaceHostedPdf(db, row, { path, totalSlides, filename });
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }

    // A real replacement announces itself; a notes re-save (no filename) only
    // says where the deck is now, so viewers aren't made to download identical
    // slides again.
    const { pdfUrl } = result;
    if (filename) await live.deckUpdated(row.id, { filename, totalSlides, pdfUrl });
    else await live.deckMoved(row.id, pdfUrl);

    res.json({ ok: true, totalSlides, filename: filename || row.filename, pdfUrl });
  });

  // GET /api/sessions/:id/remote-version — cheap republish detection for a
  // URL-backed deck. Answers with the remote PDF's validator tuple (ETag /
  // Last-Modified / Content-Length, as available) so the controller can tell,
  // without downloading anything, whether the file at `pdf_url` has changed
  // since the previous poll. Authorized like the /pdf route (controller token
  // or the logged-in owner): the values themselves are opaque strings, but
  // there is no reason to let arbitrary visitors probe them.
  //
  //   - 404 when the session is unknown/expired or not URL-backed (local and
  //     server-hosted decks have no pdf_url) — the client reads this as
  //     "nothing to watch" and stops polling.
  //   - 502 when the remote host is unreachable or errors — the client backs
  //     off and keeps today's behaviour; nothing surfaces to the presenter.
  app.get("/api/sessions/:id/remote-version", async (req, res) => {
    const row = await loadControlledSession(db, req, res, "id, local, pdf_url, user_id, controller_token", { owner: true });
    if (!row) return;
    if (row.local || !row.pdf_url) {
      res.status(404).json({ error: "This presentation is not backed by an external URL" });
      return;
    }

    const meta = await fetchRemotePdfMeta(row.pdf_url);
    if (!meta) {
      res.status(502).json({ error: "The remote host could not be reached" });
      return;
    }
    res.json(meta);
  });

  // POST /api/sessions/:id/deck-refreshed — the controller noticed (via
  // remote-version polling) that a URL-backed deck was republished at its
  // source and the presenter accepted the new version. Unlike /pdf there are
  // no bytes to store — pdf_url decks keep no server copy — so this only
  // records the new page count, clamps the current slide into range, drops
  // what plugins retained for the old deck (drawings, keyed by slide number)
  // and announces the swap to the room; every client re-fetches the URL
  // itself. The filename is unchanged: a republish replaces the content, not
  // the presentation's title.
  //
  // Unlike /pdf, the page count is asserted by the client rather than parsed
  // here — there are no bytes on this side to count. That is safe because only
  // the controller can call this, and because isValidTotalSlides bounds the
  // value: total_slides gates slide numbers, so an unbounded one would be a
  // lever, but a wrong-but-bounded one only mis-clamps the presenter's own deck
  // until the next real update.
  app.post("/api/sessions/:id/deck-refreshed", async (req, res) => {
    const totalSlides = parseInt(req.body.total_slides, 10);
    if (!isValidTotalSlides(totalSlides)) {
      res.status(400).json({ error: "A valid total_slides is required" });
      return;
    }

    const row = await loadControlledSession(
      db, req, res,
      "id, local, pdf_url, user_id, controller_token, filename, current_slide",
      { owner: true },
    );
    if (!row) return;
    if (row.local || !row.pdf_url) {
      res.status(400).json({ error: "This presentation is not backed by an external URL" });
      return;
    }

    const { error: updateError } = await db
      .from("sessions")
      .update({ total_slides: totalSlides, current_slide: clampSlide(row.current_slide, totalSlides) })
      .eq("id", row.id);
    if (updateError) {
      res.status(500).json({ error: "Failed to update session" });
      return;
    }

    await live.deckUpdated(row.id, { filename: row.filename, totalSlides });
    res.json({ ok: true, totalSlides, filename: row.filename });
  });

  // Where an ended session's audience should go next. Presenters restart:
  // a fresh upload, a different deck for the next agenda item, a session
  // ended by mistake. The viewers still hold the old code and, until now,
  // sat on a dead page. The answer is the same owner's newest live synced
  // session started within SUCCESSOR_WINDOW_MS of the ended one. That is
  // close enough to be the same meeting, and an old bookmark won't drop
  // someone into an unrelated talk days later. `next: null` means ended with
  // no successor yet, and the viewer page keeps asking. An unknown code is a
  // 404, like the session itself. Anonymous sessions have no owner to follow.
  app.get("/api/sessions/:id/next", async (req, res) => {
    const { data: row, error } = await db
      .from("sessions")
      .select("id, status, expires_at, user_id, created_at")
      .eq("id", req.params.id)
      .single();
    if (error || !row) {
      res.status(404).json({ error: "Session not found" });
      return;
    }
    const ended = row.status === "expired" || new Date(row.expires_at).getTime() <= Date.now();
    if (!ended || !row.user_id) {
      res.json({ ended, next: null });
      return;
    }

    const start = new Date(row.created_at).getTime();
    const { data: candidates } = await db
      .from("sessions")
      .select("id, created_at")
      .eq("user_id", row.user_id)
      .eq("local", false)
      .neq("status", "expired")
      .gt("expires_at", new Date().toISOString())
      .gt("created_at", row.created_at);
    const next = (candidates ?? [])
      .filter((c: { created_at: string }) => new Date(c.created_at).getTime() - start <= SUCCESSOR_WINDOW_MS)
      .sort((a: { created_at: string }, b: { created_at: string }) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())[0];
    res.json({ ended: true, next: next?.id ?? null });
  });

  // A code that matches nothing: the live session it is one typo away from,
  // if exactly one is. Viewer pages offer it as "Did you mean …?". Only live
  // synced sessions qualify, since a local deck can't be joined from
  // elsewhere anyway.
  app.get("/api/sessions/:id/similar", async (req, res) => {
    const typed = String(req.params.id).toUpperCase();
    const { data, error } = await db
      .from("sessions")
      .select("id")
      .eq("local", false)
      .neq("status", "expired")
      .gt("expires_at", new Date().toISOString());
    if (error) {
      res.status(500).json({ error: "Failed to look up sessions" });
      return;
    }
    const ids = (data ?? []).map((r: { id: string }) => r.id);
    // A code that exists needs no correction.
    const suggestion = ids.includes(typed) ? null : likelyIntendedCode(typed, ids);
    res.json({ suggestion });
  });

  app.get("/api/sessions/:id", async (req, res) => {
    const { data, error } = await db
      .from("sessions")
      .select("id, pdf_path, pdf_url, filename, total_slides, current_slide, local")
      .eq("id", req.params.id)
      .neq("status", "expired")
      .single();

    if (error || !data) {
      res.status(404).json({ error: "Session not found" });
      return;
    }

    // External sessions store the URL directly; ones we host derive a
    // public URL from the object path. Local sessions (including staged handoffs)
    // must never expose pdfUrl — the PDF only belongs in the presenter's browser.
    const pdfUrl = data.local
      ? ""
      : data.pdf_url
        ? data.pdf_url
        : data.pdf_path
          ? deckUrl(db, data.pdf_path)
          : "";

    // Return only fields the client needs; never leak controller_token,
    // passphrase, owner user_id, or internal timestamps.
    res.json({
      id: data.id,
      filename: data.filename,
      total_slides: data.total_slides,
      current_slide: data.current_slide,
      local: data.local,
      pdfUrl,
      // Whether pdfUrl points at someone else's host rather than our storage.
      // The client needs this to re-fetch a changed deck correctly: our own
      // object URLs take a cache-busting query parameter, but an external one
      // may be presigned, where an extra parameter invalidates the signature.
      external: !!data.pdf_url,
    });
  });
}
