// POST /api/sessions/github — a synced presentation from a PDF on GitHub: a
// release asset, or a file in a private repository. (A file in a public one
// needs none of this: browsers load it from raw.githubusercontent.com, see
// POST /api/sessions/external.)
//
// The PDF is copied into our storage like an uploaded one, so viewers load it
// through the session and need no GitHub access. It counts towards the
// owner's synced presentations, lives as long, and is deleted when it ends.

import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type express from "express";
import { parseGitHubPdfLink } from "../../../shared/githubLink.js";
import { getBearerToken, requireUser } from "../../auth.js";
import { isLocalMode } from "../../local/mode.js";
import { gitHubAppFromEnv, gitHubIdOf, openPrivatePdf, openPublicPdf, type GitHubFailure } from "../../lib/github.js";
import { announceDeck, replaceHostedPdf } from "../../lib/hostedDeck.js";
import { countDeckPages } from "../../lib/pdfDoc.js";
import { ownedExpiry } from "../../lib/sessionRows.js";
import { deckTitle } from "../../lib/upload.js";
import { MAX_PDF_BYTES } from "../../validation.js";
import { hasRoom, hostDeck } from "./sync.js";
import type { RouteDeps } from "./index.js";

// A refusal is answered no sooner than this. It takes one request to learn
// that the app isn't installed on a repo and four to learn that a user can't
// read it, and that difference would give away what the message doesn't.
const REFUSAL_MS = 2_500;

const FAILURES: Record<GitHubFailure, { status: number; error: string }> = {
  refused: {
    status: 404,
    error: "Couldn't open that PDF. Either it doesn't exist, your GitHub account can't read it, or Presio hasn't been given access to the repository.",
  },
  missing: { status: 404, error: "There is no such PDF in that repository. Check the release or branch, and the file name." },
  too_large: { status: 413, error: `PDF exceeds the ${MAX_PDF_BYTES / 1024 / 1024}MB limit` },
  unavailable: { status: 502, error: "GitHub couldn't be reached. Try again in a moment." },
  busy: { status: 503, error: "Too many decks are being opened right now. Try again in a moment." },
};

export function registerGitHubRoutes(app: express.Express, { supabase, io, socketState }: RouteDeps) {
  const gitHubApp = gitHubAppFromEnv();

  app.post("/api/sessions/github", async (req, res) => {
    const link = typeof req.body?.url === "string" ? parseGitHubPdfLink(req.body.url) : null;
    if (!link) {
      res.status(400).json({ error: "A link to a PDF on github.com is required" });
      return;
    }
    // Said before asking anyone to sign in for nothing.
    if (link.kind === "file" && (!gitHubApp || isLocalMode)) {
      res.status(404).json({ error: "This Presio server can't open private GitHub repositories", code: "not_configured" });
      return;
    }

    // Local mode has no accounts, so only public releases open there.
    const user = isLocalMode ? null : await requireUser(supabase, req);
    if (!user && !isLocalMode) {
      res.status(401).json({ error: "Sign in to open this presentation", code: "sign_in" });
      return;
    }

    // Opening the same link again continues the presentation it started:
    // the code stays the same, and a permalink doesn't use up a slot each time.
    const { data: earlier } = user
      ? await supabase
          .from("sessions")
          .select("id, pdf_path, filename, total_slides, current_slide, controller_token, passphrase, source_sha256")
          .eq("user_id", user.id)
          .eq("source_url", link.url)
          .eq("local", false)
          .neq("status", "expired")
          .gt("expires_at", new Date().toISOString())
          .order("created_at", { ascending: false })
      : { data: null };
    const session = earlier?.[0];
    if (user && !session && !(await hasRoom(supabase, res, user.id))) return;

    // --- Fetch it, as the public first and then on the user's behalf ---

    const started = Date.now();
    let pdf = link.kind === "release" ? await openPublicPdf(link) : ({ ok: false, reason: "missing" } as const);
    if (!pdf.ok && (pdf.reason === "missing" || pdf.reason === "unavailable") && gitHubApp && user) {
      const gitHubId = gitHubIdOf(user, getBearerToken(req));
      if (!gitHubId) {
        res.status(403).json({
          error: "This PDF isn't public. If it's in a private repository you can read, sign in with GitHub to open it.",
          code: "github_sign_in",
        });
        return;
      }
      pdf = await openPrivatePdf(gitHubApp, link, gitHubId);
      if (!pdf.ok && pdf.reason === "refused") await sleep(Math.max(0, started + REFUSAL_MS - Date.now()));
    } else if (!pdf.ok && pdf.reason === "missing") {
      pdf = { ok: false, reason: "refused" }; // private or nonexistent: unknown here
    }
    if (!pdf.ok) {
      const { status, error } = FAILURES[pdf.reason];
      res.status(status).json({ error });
      return;
    }

    const pages = await countDeckPages(pdf.buffer);
    if (!pages.ok) {
      res.status(pages.status).json({ error: pages.error });
      return;
    }
    const { totalSlides } = pages;
    const filename = deckTitle(link.file);
    const sha256 = createHash("sha256").update(pdf.buffer).digest("hex");

    // --- Start a presentation, or bring the running one up to date ---

    if (!session) {
      const hosted = await hostDeck(supabase, {
        buffer: pdf.buffer,
        filename,
        totalSlides,
        userId: user?.id ?? null,
        source: { source_url: link.url, source_sha256: sha256 },
      });
      if (!hosted.ok) {
        res.status(hosted.status).json({ error: hosted.error, code: hosted.code });
        return;
      }
      res.json({ id: hosted.id, totalSlides, controllerToken: hosted.controllerToken });
      return;
    }

    // Compared with what GitHub sent last time, not with what is stored:
    // notes edited in Presio since then are kept until the source changes.
    const changed = sha256 !== session.source_sha256;
    if (changed) {
      const replaced = await replaceHostedPdf(supabase, session, { buffer: pdf.buffer, totalSlides });
      if (!replaced.ok) {
        res.status(replaced.status).json({ error: replaced.error });
        return;
      }
    }
    // With nobody in the room this is a new talk: from the first slide, and
    // without what plugins retained for the last one.
    const empty = (await io.in(session.id).fetchSockets()).length === 0;
    const { error: updateError } = await supabase
      .from("sessions")
      .update({ source_sha256: sha256, expires_at: ownedExpiry(), ...(empty ? { current_slide: 1 } : {}) })
      .eq("id", session.id);
    if (updateError) {
      res.status(500).json({ error: "Failed to update session" });
      return;
    }
    const reset = changed || empty;
    if (reset) {
      announceDeck({ io, socketState }, session.id, { filename: session.filename, totalSlides: changed ? totalSlides : session.total_slides });
    }
    res.json({
      id: session.id,
      totalSlides: changed ? totalSlides : session.total_slides,
      controllerToken: session.controller_token,
      passphrase: session.passphrase,
      // For the presenter's browser, which may hold this session's old PDF in
      // its cache, and its own copy of what plugins retained.
      continued: true,
      reset,
    });
  });
}
