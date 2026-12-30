// How a presentation window hears about its session: a BroadcastChannel to
// the other windows of this browser, always, and for a synced deck the socket
// to the server as well — joined, kept joined across reconnects, and
// reconciled.

import { useEffect, useRef } from "react";
import type { NavigateFunction, SetURLSearchParams } from "react-router-dom";
import { socket } from "@/lib/socket";
import { startClockSync } from "@/lib/clock";
import { getSessionAuth } from "@/lib/utils";
import { isAudienceZoom, NO_ZOOM, type AudienceZoom } from "@/lib/audienceZoom";
import { checkProtocol } from "@/lib/protocol";
import { trackSocketTransport } from "@/lib/socketTransport";

/** The error a viewer shows once its synced session has been ended. */
export const SESSION_ENDED = "This presentation has ended";

/** A deck to show, as the server describes it. */
export interface DeckUpdate {
  totalSlides: number;
  /** Absent when only the deck's address is known to have changed. */
  filename?: string;
  /**
   * Where this version of the deck is. A server that sends it gives every
   * version its own URL; one that doesn't overwrites the deck in place.
   */
  pdfUrl?: string;
}

/** The URL in a server message, when it has a usable one. */
const urlIn = (pdfUrl: unknown): string | undefined => (typeof pdfUrl === "string" && pdfUrl ? pdfUrl : undefined);

export interface SessionTransportOptions {
  id: string | undefined;
  /** Whether the deck is local; null while that isn't known yet. */
  local: boolean | null;
  requestedRole: string;
  /** What this window answers a local viewer's state request with (as the controller). */
  stateRef: React.RefObject<{ currentSlide: number; totalSlides: number; blanked: boolean; zoom: AudienceZoom }>;
  setCurrentSlide: React.Dispatch<React.SetStateAction<number>>;
  setTotalSlides: (total: number) => void;
  setBlanked: (blanked: boolean) => void;
  setViewerSlide: (slide: number | null) => void;
  /** The presenter's zoom into the slide, for a viewer to show. */
  setZoom: (zoom: AudienceZoom) => void;
  /** A window that asked to be the controller was let in as a viewer: it
   *  holds no controller token for the session (or a stale one). */
  onControlDenied: () => void;
  setError: (message: string) => void;
  applyRole: (role: string) => void;
  applyDeckUpdate: (deck: DeckUpdate) => Promise<void>;
  /** The deck's current address, on joining: load it if this window shows another version. */
  followDeck: (deck: DeckUpdate & { pdfUrl: string }) => void;
  /** The deck moved to another address without changing its slides (notes were saved). */
  moveDeck: (pdfUrl: string) => void;
  navigate: NavigateFunction;
  setSearchParams: SetURLSearchParams;
}

/** Subscribes this window to its session; returns the channel to its other windows. */
export function useSessionTransport({
  id,
  local,
  requestedRole,
  stateRef,
  setCurrentSlide,
  setTotalSlides,
  setBlanked,
  setViewerSlide,
  setZoom,
  onControlDenied,
  setError,
  applyRole,
  applyDeckUpdate,
  followDeck,
  moveDeck,
  navigate,
  setSearchParams,
}: SessionTransportOptions) {
  const channelRef = useRef<BroadcastChannel | null>(null);

  useEffect(() => {
    if (local === null) return; // wait until we know local vs. server

    const channel = new BroadcastChannel(`presio-${id}`);
    channelRef.current = channel;
    channel.onmessage = (e) => {
      const { type, payload } = e.data;
      if (type === "slide_update") setCurrentSlide(payload.slideNumber);
      else if (type === "blank_update") setBlanked(payload.blanked);
      else if (type === "zoom_update") setZoom(isAudienceZoom(payload) ? payload : NO_ZOOM);
      else if (type === "deck_update") void applyDeckUpdate(payload);
      else if (type === "session_ended") navigate("/", { replace: true });
      else if (type === "rekeyed") {
        // The presenter shared this deck from another window. Its local record
        // is gone and the code the server minted is where it lives now, so
        // follow it — the alternative is a viewer left on an id that no longer
        // resolves to anything.
        navigate(`/s/${payload.id}?role=${requestedRole}`, { replace: true });
      }
      else if (type === "state_request") {
        // Controller is the source of truth for a local session; reply so a
        // newly opened or reloaded window can catch up.
        if (requestedRole === "controller") {
          channel.postMessage({ type: "state_sync", payload: stateRef.current });
        }
      } else if (type === "state_sync") {
        setCurrentSlide(payload.currentSlide);
        if (payload.totalSlides) setTotalSlides(payload.totalSlides);
        setBlanked(payload.blanked);
        setZoom(isAudienceZoom(payload.zoom) ? payload.zoom : NO_ZOOM);
      }
    };

    // Local sessions never touch the server: no socket, sync over the channel.
    if (local) {
      // Subscribing to a transport: the role this window starts with is part
      // of setting that transport up, not something a render can derive.
      applyRole(requestedRole);
      channel.postMessage({ type: "state_request" });
      return () => {
        channel.close();
        channelRef.current = null;
      };
    }

    const { controllerToken } = getSessionAuth(id!);

    // Re-emit join on every (re)connect, not just the first mount. Socket.io
    // transparently reconnects after a network blip, server restart, or a
    // sleeping laptop, but the reconnected socket is in no room and would
    // silently miss every broadcast until it re-joins (looking connected the
    // whole time). The server answers join_session with full session_state, so
    // this also reconciles anything that changed while we were away, and
    // re-registers the controller after a server restart wiped its in-memory map.
    const join = () => {
      // A dropped connection is what a deploy looks like from here.
      void checkProtocol();
      socket.emit("join_session", { sessionId: id, role: requestedRole, token: controllerToken });
    };

    socket.on("connect", join);
    socket.connect();
    startClockSync();
    const stopTransportCount = trackSocketTransport(requestedRole);
    if (socket.connected) join();

    // Re-request authoritative state when a viewer's tab returns to the
    // foreground — background tabs get frozen and can miss broadcasts.
    const reconcile = () => {
      if (requestedRole === "viewer" && !document.hidden && socket.connected) join();
    };
    document.addEventListener("visibilitychange", reconcile);

    // Recovery / reconciliation watchdog. While disconnected, every role nudges
    // the socket to reconnect on a fast 5s cadence so a dropped connection comes
    // back quickly instead of waiting out socket.io's backoff. While connected,
    // viewers re-request state on a slow backstop interval in case a broadcast
    // was ever dropped without a disconnect — kept infrequent and skipped while
    // hidden so a large audience can't hammer the server. The controller is
    // excluded from the backstop: it drives state, so reconciling it from the
    // server could yank it back mid-advance.
    const RECONNECT_EVERY_MS = 5000;
    const RECONCILE_EVERY_MS = 30000;
    let sinceReconcile = 0;
    const watchdog = setInterval(() => {
      if (!socket.connected) {
        socket.connect(); // idempotent; nudges reconnection if it stalled
        sinceReconcile = 0;
        return;
      }
      sinceReconcile += RECONNECT_EVERY_MS;
      if (sinceReconcile >= RECONCILE_EVERY_MS && requestedRole === "viewer" && !document.hidden) {
        sinceReconcile = 0;
        join();
      }
    }, RECONNECT_EVERY_MS);

    socket.on("session_state", ({ currentSlide, totalSlides, role: grantedRole, zoom, pdfUrl, filename }) => {
      const url = urlIn(pdfUrl);
      if (url) followDeck({ pdfUrl: url, totalSlides, filename: typeof filename === "string" ? filename : undefined });
      setCurrentSlide(currentSlide);
      setTotalSlides(totalSlides);
      setZoom(isAudienceZoom(zoom) ? zoom : NO_ZOOM);
      if (grantedRole && grantedRole !== requestedRole) {
        if (requestedRole === "controller" && grantedRole === "viewer") onControlDenied();
        applyRole(grantedRole);
        setSearchParams({ role: grantedRole }, { replace: true });
      } else {
        applyRole(requestedRole);
      }
    });

    socket.on("slide_update", ({ slideNumber }) => {
      setCurrentSlide(slideNumber);
    });

    // The controller corrected the session's page count against the document
    // it loaded; follow suit and stay in range.
    socket.on("total_slides_update", ({ totalSlides }: { totalSlides: number }) => {
      setTotalSlides(totalSlides);
      setCurrentSlide((slide) => Math.min(Math.max(slide, 1), totalSlides));
    });

    socket.on("sync_all", () => {
      setViewerSlide(null);
    });

    socket.on("blank_update", ({ blanked }: { blanked: boolean }) => {
      setBlanked(blanked);
    });

    socket.on("zoom_update", (zoom: unknown) => {
      setZoom(isAudienceZoom(zoom) ? zoom : NO_ZOOM);
    });

    // The controller replaced the deck (server broadcast from the replace
    // endpoint); reload the new document under the same session. The window
    // that performed the replace has usually applied it already, straight from
    // the reply to its own upload — this then coalesces into that swap.
    socket.on("deck_updated", (payload: DeckUpdate) => {
      void applyDeckUpdate({ ...payload, pdfUrl: urlIn(payload.pdfUrl) });
    });

    // Notes were saved into the deck: same slides, so nothing to reload, but
    // it's at a new address and the old one goes away.
    socket.on("deck_moved", ({ pdfUrl }: { pdfUrl?: unknown }) => {
      const url = urlIn(pdfUrl);
      if (url) moveDeck(url);
    });

    // Another window took controllership (same token, e.g. a second tab).
    // Demote this one to a viewer — updating the role param re-runs this
    // effect, so the tab rejoins as a viewer and won't grab control back on
    // its next reconnect.
    socket.on("controller_replaced", () => {
      applyRole("viewer");
      setSearchParams({ role: "viewer" }, { replace: true });
    });

    socket.on("error", ({ message }) => {
      setError(message);
    });

    // The controller's other windows go home with it. A viewer stays put on
    // an "ended" notice instead: the presenter often starts a new session
    // straight away, and the page follows them there (useSessionSuccessor).
    socket.on("session_ended", () => {
      if (requestedRole !== "viewer") {
        navigate("/", { replace: true });
        return;
      }
      // Nothing left to rejoin: stop the watchdog reconnecting the whole
      // audience every few seconds into a "Session not found".
      clearInterval(watchdog);
      socket.off("connect", join);
      setError(SESSION_ENDED);
    });

    return () => {
      channel.close();
      channelRef.current = null;
      document.removeEventListener("visibilitychange", reconcile);
      clearInterval(watchdog);
      stopTransportCount();
      socket.off("connect", join);
      socket.off("session_state");
      socket.off("slide_update");
      socket.off("total_slides_update");
      socket.off("sync_all");
      socket.off("blank_update");
      socket.off("zoom_update");
      socket.off("deck_updated");
      socket.off("deck_moved");
      socket.off("controller_replaced");
      socket.off("error");
      socket.off("session_ended");
      socket.disconnect();
    };
  }, [id, local, requestedRole, navigate, setSearchParams, applyRole, applyDeckUpdate, followDeck, moveDeck, stateRef, setCurrentSlide, setTotalSlides, setBlanked, setViewerSlide, setZoom, onControlDenied, setError]);

  return channelRef;
}
