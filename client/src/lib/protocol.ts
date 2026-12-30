// Noticing that this page and the server no longer fit together: a tab (or an
// installed app) left open across a breaking deploy, or across its rollback.
// The server reports a protocol number (shared/protocol.ts); when it differs
// from the one this page was built with, only a reload helps.

import { PROTOCOL } from "@shared/protocol";

const CHECK_EVERY_MS = 5 * 60_000;
/** Checks asked for closer together than this share one answer. */
const MIN_GAP_MS = 10_000;
/** The server protocol this tab has already reloaded itself for. */
const RELOADED_KEY = "presio:protocol-reload";

let outdated = false;
let lastCheck = 0;
const listeners = new Set<() => void>();

export const isOutdated = () => outdated;

export function onOutdatedChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function setOutdated(next: boolean) {
  if (outdated === next) return;
  outdated = next;
  for (const l of listeners) l();
}

/** An audience's window, which reloads by itself: nobody may be at it (a projector). */
function isAudienceWindow(): boolean {
  return (
    /^\/s\/[^/]+\/?$/.test(window.location.pathname) &&
    (new URLSearchParams(window.location.search).get("role") ?? "viewer") === "viewer"
  );
}

/**
 * Reload once per server protocol. If the reload brings back the same old page
 * (a cache in between), the window stays as it is instead of reloading forever.
 * Returns whether it is reloading.
 */
function reloadOnce(serverProtocol: number): boolean {
  try {
    if (sessionStorage.getItem(RELOADED_KEY) === String(serverProtocol)) return false;
    sessionStorage.setItem(RELOADED_KEY, String(serverProtocol));
  } catch {
    return false; // Nowhere to remember it: a reload could loop.
  }
  window.location.reload();
  return true;
}

/**
 * Ask the server which protocol it speaks. A failed check says nothing: no
 * network, no server (a deck opened offline), a server from before this
 * number, or `npm run dev`, where /healthz answers with the app's own HTML.
 */
export async function checkProtocol(): Promise<void> {
  const now = Date.now();
  if (now - lastCheck < MIN_GAP_MS) return;
  lastCheck = now;
  let server: unknown;
  try {
    const res = await fetch("/healthz", { cache: "no-store" });
    if (!res.ok) return;
    server = ((await res.json()) as { protocol?: unknown }).protocol;
  } catch {
    return;
  }
  if (typeof server !== "number") return;
  if (server === PROTOCOL) {
    try {
      sessionStorage.removeItem(RELOADED_KEY);
    } catch { /* storage blocked */ }
    setOutdated(false);
    return;
  }
  if (isAudienceWindow() && reloadOnce(server)) return;
  setOutdated(true);
}

/** Check now, whenever the page returns to the foreground, and every few minutes. */
export function watchProtocol(): () => void {
  const check = () => {
    if (!document.hidden) void checkProtocol();
  };
  check();
  // Not skipped while hidden: a window behind others, or on a second screen
  // the OS counts as covered, still needs to find out.
  const timer = setInterval(() => void checkProtocol(), CHECK_EVERY_MS);
  document.addEventListener("visibilitychange", check);
  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", check);
  };
}
