// Handouts: a deck anyone with the link pages through on their own, with no
// presenter and no live session (/h/:id in the client). The presenter's
// browser uploads a copy of the deck and a snapshot of the plugins its
// viewers would run; the handout keeps both for HANDOUT_TTL_MS, independent
// of any presentation of the same deck.
//
//   POST   /api/handouts           — create one (multipart: pdf, filename, plugins)
//   GET    /api/handouts/:id       — what the handout page loads (public)
//   POST   /api/handouts/:id/pdf   — replace its deck, same link (owner)
//   DELETE /api/handouts/:id       — take it down (owner)
//
// Creating one needs a signed-in account (so local mode, which has none,
// has no handouts). Changing or deleting it: the token handed back on create
// (x-handout-token), or the signed-in account that created it.

import type express from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { customAlphabet, nanoid } from "nanoid";
import { requireUser, resolveOptionalUserId, safeEqual } from "../auth.js";
import { isLocalMode } from "../local/mode.js";
import { countDeckPages } from "../lib/pdfDoc.js";
import { deckTitle, isPdfUpload, singleField, uploadField } from "../lib/upload.js";

/** How long a handout lives after it's created or its deck replaced. */
export const HANDOUT_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** How many live handouts one account may have (hosted mode: storage). */
export const MAX_HANDOUTS = 10;

/** The plugin snapshot's size limit, as JSON. */
const MAX_PLUGINS_BYTES = 64 * 1024;

// The join codes' alphabet (no I, O, 0, 1), two characters longer: a handout
// is public to whoever has the link, so it shouldn't be one guess away.
const generateHandoutId = customAlphabet("ABCDEFGHJKLMNPQRSTUVWXYZ23456789", 8);

const UNIQUE_VIOLATION = "23505";

const expiry = () => new Date(Date.now() + HANDOUT_TTL_MS).toISOString();
const nowIso = () => new Date().toISOString();

/** A fresh object path: not derivable from the id, and new per version so a
 *  cached copy of the old deck is never served for the new one. */
const newPdfPath = () => `handouts/${nanoid(32)}.pdf`;

interface PluginSnapshot {
  plugins: { id: string; url: string; hash: string; manifest: Record<string, unknown> }[];
  settings: Record<string, Record<string, unknown>>;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * The plugins field: a JSON snapshot of the plugins the handout runs (as a
 * presenter publishes them to a session's viewers) and their settings.
 * Absent means none; anything malformed is an error, not silently dropped.
 */
function parsePlugins(raw: unknown): PluginSnapshot | string {
  if (raw === undefined || raw === "") return { plugins: [], settings: {} };
  if (typeof raw !== "string") return "plugins was sent more than once";
  if (raw.length > MAX_PLUGINS_BYTES) return "plugins is too large";
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return "plugins isn't valid JSON";
  }
  if (!isRecord(v) || !Array.isArray(v.plugins)) return "plugins must be an object with a plugins array";
  const plugins: PluginSnapshot["plugins"] = [];
  for (const p of v.plugins) {
    if (!isRecord(p) || typeof p.id !== "string" || typeof p.url !== "string" || typeof p.hash !== "string") {
      return "each plugin needs an id, url and hash";
    }
    plugins.push({ id: p.id, url: p.url, hash: p.hash, manifest: isRecord(p.manifest) ? p.manifest : {} });
  }
  const settings: PluginSnapshot["settings"] = {};
  if (isRecord(v.settings)) {
    for (const [id, values] of Object.entries(v.settings)) if (isRecord(values)) settings[id] = values;
  }
  return { plugins, settings };
}

function readPlugins(stored: unknown): PluginSnapshot {
  try {
    const v = typeof stored === "string" ? JSON.parse(stored) : stored;
    if (isRecord(v) && Array.isArray(v.plugins)) return v as unknown as PluginSnapshot;
  } catch {
    /* fall through */
  }
  return { plugins: [], settings: {} };
}

/** Live handouts this account has, or null when the count failed. */
async function liveCount(supabase: SupabaseClient, userId: string): Promise<number | null> {
  const { count, error } = await supabase
    .from("handouts")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .gt("expires_at", nowIso());
  return error ? null : (count ?? 0);
}

async function insertHandout(supabase: SupabaseClient, row: Record<string, unknown>): Promise<string | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const id = generateHandoutId();
    const { error } = await supabase.from("handouts").insert({ ...row, id });
    if (!error) return id;
    if (error.code !== UNIQUE_VIOLATION) {
      console.error("Failed to create handout:", error);
      return null;
    }
  }
  return null;
}

interface HandoutRow {
  id: string;
  pdf_path: string;
  owner_token: string;
  user_id: string | null;
}

/** The live handout `req.params.id` names, when the caller owns it; otherwise answers and returns null. */
async function loadOwned(supabase: SupabaseClient, req: express.Request, res: express.Response): Promise<HandoutRow | null> {
  const { data: row, error } = await supabase
    .from("handouts")
    .select("id, pdf_path, owner_token, user_id")
    .eq("id", String(req.params.id).toUpperCase())
    .gt("expires_at", nowIso())
    .single();
  if (error || !row) {
    res.status(404).json({ error: "Handout not found or expired" });
    return null;
  }
  const userId = await resolveOptionalUserId(supabase, req);
  const token = req.get("x-handout-token") || "";
  if (!safeEqual(token, row.owner_token) && !(userId && row.user_id === userId)) {
    res.status(403).json({ error: "Not authorized" });
    return null;
  }
  return row as HandoutRow;
}

export function registerHandoutRoutes(app: express.Express, supabase: SupabaseClient) {
  const bucket = () => supabase.storage.from("presentations");

  app.post("/api/handouts", uploadField("pdf"), async (req, res) => {
    // A handout is an account's: it stores the deck on the server for
    // anyone with the link, so it needs a signed-in owner, and each account
    // has a cap. Local mode has no accounts, so no handouts either.
    if (isLocalMode) {
      res.status(403).json({ error: "Handout links need accounts, which this Presio doesn't have", code: "accounts_required" });
      return;
    }
    const user = await requireUser(supabase, req);
    if (!user) {
      res.status(401).json({ error: "Sign in to create a handout link" });
      return;
    }
    const userId = user.id;
    const live = await liveCount(supabase, userId);
    if (live === null) {
      res.status(500).json({ error: "Failed to check handout limit" });
      return;
    }
    if (live >= MAX_HANDOUTS) {
      res.status(403).json({
        error: `You can have at most ${MAX_HANDOUTS} handout links at once. Delete one before creating another.`,
        code: "cap_reached",
      });
      return;
    }

    const file = req.file;
    if (!isPdfUpload(file)) {
      res.status(400).json({ error: "A PDF file is required" });
      return;
    }
    const rawName = singleField(req.body.filename);
    if (rawName === null) {
      res.status(400).json({ error: "filename was sent more than once" });
      return;
    }
    const plugins = parsePlugins(req.body.plugins);
    if (typeof plugins === "string") {
      res.status(400).json({ error: plugins });
      return;
    }
    const pages = await countDeckPages(file.buffer);
    if (!pages.ok) {
      res.status(pages.status).json({ error: pages.error });
      return;
    }

    const pdfPath = newPdfPath();
    const { error: uploadError } = await bucket().upload(pdfPath, file.buffer, { contentType: "application/pdf", upsert: false });
    if (uploadError) {
      console.error("Failed to store handout PDF:", uploadError);
      res.status(500).json({ error: "Failed to upload PDF" });
      return;
    }

    const ownerToken = nanoid(24);
    const expiresAt = expiry();
    const id = await insertHandout(supabase, {
      pdf_path: pdfPath,
      filename: deckTitle(rawName) || "Presentation",
      total_slides: pages.totalSlides,
      plugins: JSON.stringify(plugins),
      owner_token: ownerToken,
      user_id: userId,
      expires_at: expiresAt,
    });
    if (!id) {
      await bucket().remove([pdfPath]);
      res.status(500).json({ error: "Failed to create handout" });
      return;
    }
    res.json({ id, ownerToken, totalSlides: pages.totalSlides, expiresAt });
  });

  app.get("/api/handouts/:id", async (req, res) => {
    const { data: row, error } = await supabase
      .from("handouts")
      .select("id, pdf_path, filename, total_slides, plugins, expires_at")
      .eq("id", String(req.params.id).toUpperCase())
      .gt("expires_at", nowIso())
      .single();
    if (error || !row) {
      res.status(404).json({ error: "This handout link doesn't exist or has expired" });
      return;
    }
    res.json({
      id: row.id,
      filename: row.filename,
      totalSlides: row.total_slides,
      pdfUrl: bucket().getPublicUrl(row.pdf_path).data.publicUrl,
      plugins: readPlugins(row.plugins),
      expiresAt: row.expires_at,
    });
  });

  // Same link, new deck (and plugin snapshot); the 30 days start over.
  app.post("/api/handouts/:id/pdf", uploadField("pdf"), async (req, res) => {
    const row = await loadOwned(supabase, req, res);
    if (!row) return;
    const file = req.file;
    if (!isPdfUpload(file)) {
      res.status(400).json({ error: "A PDF file is required" });
      return;
    }
    const plugins = parsePlugins(req.body.plugins);
    if (typeof plugins === "string") {
      res.status(400).json({ error: plugins });
      return;
    }
    const pages = await countDeckPages(file.buffer);
    if (!pages.ok) {
      res.status(pages.status).json({ error: pages.error });
      return;
    }
    const pdfPath = newPdfPath();
    const { error: uploadError } = await bucket().upload(pdfPath, file.buffer, { contentType: "application/pdf", upsert: false });
    if (uploadError) {
      res.status(500).json({ error: "Failed to upload PDF" });
      return;
    }
    const rawName = typeof req.body.filename === "string" ? deckTitle(req.body.filename) : "";
    const expiresAt = expiry();
    const { error: updateError } = await supabase
      .from("handouts")
      .update({
        pdf_path: pdfPath,
        total_slides: pages.totalSlides,
        plugins: JSON.stringify(plugins),
        expires_at: expiresAt,
        ...(rawName ? { filename: rawName } : {}),
      })
      .eq("id", row.id);
    if (updateError) {
      await bucket().remove([pdfPath]);
      res.status(500).json({ error: "Failed to update handout" });
      return;
    }
    if (row.pdf_path) await bucket().remove([row.pdf_path]);
    res.json({ id: row.id, totalSlides: pages.totalSlides, expiresAt });
  });

  app.delete("/api/handouts/:id", async (req, res) => {
    const row = await loadOwned(supabase, req, res);
    if (!row) return;
    await expireHandouts(supabase, [row], { now: true });
    res.json({ ok: true });
  });
}

/**
 * Removes handouts' PDFs and marks them gone. The rows are kept (with an
 * empty pdf_path) so a short id is never reissued to someone else soon after.
 */
export async function expireHandouts(
  supabase: SupabaseClient,
  rows: { id: string; pdf_path: string }[],
  { now = false } = {},
): Promise<void> {
  if (!rows.length) return;
  const paths = rows.map((r) => r.pdf_path).filter(Boolean);
  if (paths.length) await supabase.storage.from("presentations").remove(paths);
  await supabase
    .from("handouts")
    .update({ pdf_path: "", ...(now ? { expires_at: nowIso() } : {}) })
    .in("id", rows.map((r) => r.id));
}

/** The hourly sweep: handouts past their expiry that still hold a PDF. */
export async function sweepExpiredHandouts(supabase: SupabaseClient): Promise<number> {
  const { data } = await supabase
    .from("handouts")
    .select("id, pdf_path")
    .neq("pdf_path", "")
    .lt("expires_at", nowIso());
  if (!data?.length) return 0;
  await expireHandouts(supabase, data);
  return data.length;
}
