// Handouts: a deck shared by a short link (/h/<id>) that anyone opens to page
// through on their own — no presenter, no live session. A signed-in
// presenter's browser uploads a copy of the deck with a snapshot of the
// plugins its viewers would run (server/routes/handouts.ts); this browser
// remembers the handout it made of each deck, so the share dialog can show,
// update or delete it. An upload carries on with the dialog closed: its
// progress is kept here, per deck, not in the dialog.

import { authEnabled } from "@/lib/authMode";
import { supabase } from "@/lib/supabaseClient";
import { handoutKey, lsGet, lsRemove, lsSet } from "@/lib/storage";
import { MAX_PDF_BYTES, MAX_PDF_MB } from "@/lib/limits";
import { resolvePluginSettings } from "@/lib/settings";
import { publishedPlugins, type PublishedPlugin } from "@/lib/plugins/usePluginSocket";
import type { LoadedPlugin } from "@/lib/plugins/manifest";
import { appOrigin, viewerOrigin } from "@/lib/origins";

/** What a handout runs: the plugins with a viewer side, and their settings. */
export interface HandoutPlugins {
  plugins: PublishedPlugin[];
  settings: Record<string, Record<string, unknown>>;
}

/** GET /api/handouts/:id */
export interface HandoutInfo {
  id: string;
  filename: string;
  totalSlides: number;
  pdfUrl: string;
  plugins: HandoutPlugins;
  expiresAt: string;
}

/** A handout this browser made, for a deck. */
export interface HandoutRecord {
  id: string;
  ownerToken: string;
  expiresAt: string;
  /** What it was made from (handoutFingerprint), to tell whether the deck
   *  has changed since. Absent: unknown. */
  fingerprint?: string;
}

/** Whether handout links exist in this build: they need accounts. */
export const handoutsAvailable = authEnabled;

/**
 * What a handout of this deck would be made from: the PDF's bytes and the
 * plugins it would run. Null where it can't be told (no crypto.subtle).
 */
export async function handoutFingerprint(bytes: Uint8Array, plugins: HandoutPlugins): Promise<string | null> {
  try {
    const pdf = await crypto.subtle.digest("SHA-256", bytes.slice().buffer);
    const hex = [...new Uint8Array(pdf)].map((b) => b.toString(16).padStart(2, "0")).join("");
    return `${hex}:${JSON.stringify(plugins)}`;
  } catch {
    return null;
  }
}

/** Where a handout opens: the viewer origin when the deployment has one
 *  (it runs the deck's plugins), else `origin` (this machine's LAN address
 *  for a local deployment). */
export const handoutUrl = (id: string, origin: string = appOrigin) => `${viewerOrigin ?? origin}/h/${id}`;

export function handoutRecord(deckId: string): HandoutRecord | null {
  const r = lsGet<HandoutRecord | null>(handoutKey(deckId), null);
  if (!r || typeof r.id !== "string" || typeof r.ownerToken !== "string") return null;
  // Past its expiry the link is gone; so is the record.
  if (r.expiresAt && Date.parse(r.expiresAt) <= Date.now()) {
    lsRemove(handoutKey(deckId));
    return null;
  }
  return r;
}

/** The snapshot of the presenter's plugins a handout runs. */
export function handoutPlugins(plugins: LoadedPlugin[]): HandoutPlugins {
  const published = publishedPlugins(plugins);
  const settings: HandoutPlugins["settings"] = {};
  for (const p of plugins) {
    if (published.some((q) => q.id === p.id)) settings[p.id] = resolvePluginSettings(p.id, p.manifest.contributes.settings);
  }
  return { plugins: published, settings };
}

async function authHeaders(ownerToken?: string): Promise<Record<string, string>> {
  const headers: Record<string, string> = {};
  if (ownerToken) headers["x-handout-token"] = ownerToken;
  if (authEnabled) {
    const { data } = await supabase.auth.getSession();
    if (data.session) headers.Authorization = `Bearer ${data.session.access_token}`;
  }
  return headers;
}

async function failure(res: Response, fallback: string): Promise<Error> {
  const body = await res.json().catch(() => ({}));
  return new Error(typeof body.error === "string" ? body.error : fallback);
}

function form(bytes: Uint8Array, filename: string, plugins: HandoutPlugins): FormData {
  if (bytes.byteLength > MAX_PDF_BYTES) throw new Error(`This PDF is over the ${MAX_PDF_MB} MB upload limit`);
  const f = new FormData();
  f.append("pdf", new Blob([bytes.slice()], { type: "application/pdf" }), `${filename || "presentation"}.pdf`);
  f.append("filename", filename);
  f.append("plugins", JSON.stringify(plugins));
  return f;
}

/** Make a handout of this deck, or (when this browser has one for it) put
 *  this version of the deck behind the same link. */
async function upload(
  deckId: string,
  deck: { bytes: Uint8Array; filename: string },
  plugins: HandoutPlugins,
): Promise<HandoutRecord> {
  const fingerprint = (await handoutFingerprint(deck.bytes, plugins)) ?? undefined;
  const existing = handoutRecord(deckId);
  if (existing) {
    const res = await fetch(`/api/handouts/${existing.id}/pdf`, {
      method: "POST",
      headers: await authHeaders(existing.ownerToken),
      body: form(deck.bytes, deck.filename, plugins),
    });
    // Gone (expired, or deleted elsewhere): make a new one instead.
    if (res.status !== 404) {
      if (!res.ok) throw await failure(res, "Couldn't update the handout");
      const { expiresAt } = await res.json();
      const record = { ...existing, expiresAt, fingerprint };
      lsSet(handoutKey(deckId), record);
      return record;
    }
    lsRemove(handoutKey(deckId));
  }
  const res = await fetch("/api/handouts", {
    method: "POST",
    headers: await authHeaders(),
    body: form(deck.bytes, deck.filename, plugins),
  });
  if (!res.ok) throw await failure(res, "Couldn't create the handout");
  const { id, ownerToken, expiresAt } = await res.json();
  const record: HandoutRecord = { id, ownerToken, expiresAt, fingerprint };
  lsSet(handoutKey(deckId), record);
  return record;
}

async function remove(deckId: string): Promise<void> {
  const existing = handoutRecord(deckId);
  if (!existing) return;
  const res = await fetch(`/api/handouts/${existing.id}`, { method: "DELETE", headers: await authHeaders(existing.ownerToken) });
  if (!res.ok && res.status !== 404) throw await failure(res, "Couldn't delete the handout");
  lsRemove(handoutKey(deckId));
}

export async function fetchHandout(id: string): Promise<HandoutInfo> {
  const res = await fetch(`/api/handouts/${encodeURIComponent(id)}`);
  if (!res.ok) throw await failure(res, "Couldn't open this handout");
  return res.json();
}

// --- Per-deck state, outliving the dialog ---

export interface HandoutState {
  record: HandoutRecord | null;
  /** An upload or delete running now. */
  busy: "publish" | "delete" | null;
  error: string;
  /** The last upload replaced an existing handout. */
  updated: boolean;
}

const states = new Map<string, HandoutState>();
const listeners = new Set<() => void>();

export function handoutState(deckId: string): HandoutState {
  let s = states.get(deckId);
  if (!s) {
    s = { record: handoutRecord(deckId), busy: null, error: "", updated: false };
    states.set(deckId, s);
  }
  return s;
}

function setState(deckId: string, patch: Partial<HandoutState>) {
  states.set(deckId, { ...handoutState(deckId), ...patch });
  for (const l of listeners) l();
}

export function subscribeHandouts(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Make or update this deck's handout; runs on with the dialog closed. */
export async function publishHandout(deckId: string, deck: { bytes: Uint8Array; filename: string }, plugins: HandoutPlugins) {
  if (handoutState(deckId).busy) return;
  const had = !!handoutState(deckId).record;
  setState(deckId, { busy: "publish", error: "", updated: false });
  try {
    setState(deckId, { record: await upload(deckId, deck, plugins), busy: null, updated: had });
  } catch (e) {
    setState(deckId, { busy: null, error: e instanceof Error ? e.message : "Couldn't create the handout" });
  }
}

export async function deleteHandout(deckId: string) {
  if (handoutState(deckId).busy) return;
  setState(deckId, { busy: "delete", error: "", updated: false });
  try {
    await remove(deckId);
    setState(deckId, { record: null, busy: null });
  } catch (e) {
    setState(deckId, { busy: null, error: e instanceof Error ? e.message : "Couldn't delete the handout" });
  }
}
