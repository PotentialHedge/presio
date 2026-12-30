import { useEffect, useState, useRef, useCallback, useMemo } from "react";
import { useParams, useSearchParams, useNavigate, useLocation, Link } from "react-router-dom";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { loadPdf, loadPdfData, freshPdfUrl, loadLatestPdf, renderPageInto, clearCache, destroyPdf, preloadPdf, isTransient, SLIDE_AHEAD } from "@/lib/pdf";
import { makeDeck, loadDeckExtras, type DeckExtras } from "@/lib/deck";
import { takeOpenedPdf } from "@/lib/deckHandoff";
import { useRenderTargetSize } from "@/hooks/useRenderTargetSize";
import { useElementRef } from "@/hooks/useElementRef";
import { lsGetString, lsSetString, lsRemove, deckWatchKey, slideKey } from "@/lib/storage";
import { socket } from "@/lib/socket";
import { useLatestRef } from "@/hooks/useLatestRef";
import { useSessionTransport, SESSION_ENDED, type DeckUpdate } from "@/hooks/useSessionTransport";
import { useDeckRecovery } from "@/hooks/useDeckRecovery";
import { useSessionSuccessor } from "@/hooks/useSessionSuccessor";
import { useCodeSuggestion } from "@/hooks/useCodeSuggestion";
import { sharingAvailable } from "@/lib/siteMode";
import { DeckLoadTimer } from "@/lib/deckLoadMetrics";
import { endSession } from "@/lib/utils";
import { idbGet, idbPut, idbDelete } from "@/lib/localStore";
import { isLocalDeckId } from "@/lib/localId";
import { clearLinkPassphrase, controllerHeaders, readLinkPassphrase, signInWithPassphrase } from "@/lib/sessionAuth";
import { NO_ZOOM, sameAudienceZoom, type AudienceZoom } from "@/lib/audienceZoom";
import { useSetting } from "@/lib/settings";
import { useWakeLock } from "@/hooks/useWakeLock";
import { readPdfFile } from "@/lib/deckImport";
import { watchRemoteDeck } from "@/lib/remoteDeckPoller";
import {
  DeckWatcher,
  isDeckWatchSupported,
  isDeckWatchMode,
  type DeckWatchMode,
  type DeckWatchStatus,
} from "@/lib/deckWatcher";
import { ConfirmDeckReloadDialog } from "@/components/controller/ConfirmDeckReloadDialog";
import { track, startRecording, captureException } from "@/lib/analytics";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { usePluginHost } from "@/lib/plugins/usePluginHost";
import { ControllerView } from "./ControllerView";
import { ViewerView } from "./ViewerView";
import { LocalDeckElsewhere } from "@/components/LocalDeckElsewhere";

const SESSION_NOT_FOUND = "Session not found";
/** The deck download kept failing even after loadPdf's retries. */
const DOWNLOAD_FAILED = "Couldn't download the presentation";
/** A local deck opened somewhere its PDF isn't (another browser or device). */
const LOCAL_ELSEWHERE = "This presentation is only available in the same browser on the device it was created on";

/** How often a pinch-zoom reaches the audience while it's running. */
const ZOOM_SEND_MS = 50;

export default function Presentation() {
  const { id } = useParams<{ id: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  // Set by Home when it navigates here right after replacing this deck's PDF
  // (see the initial load below). A timestamp, not a flag, so the cache-busted
  // URL is stable across reloads of this page.
  const replacedAt = (useLocation().state as { deckReplaced?: number } | null)?.deckReplaced;
  const requestedRole = searchParams.get("role") || "viewer";
  const [role, setRole] = useState(requestedRole);
  // The role once the session actually settles it — null while the request is
  // still in flight, since the server can hand back something other than what
  // the URL asked for. Only this drives analytics, never `requestedRole`.
  const [settledRole, setSettledRole] = useState<string | null>(null);
  const applyRole = useCallback((next: string) => {
    setRole(next);
    setSettledRole(next);
  }, []);
  const settledRoleRef = useLatestRef(settledRole);

  // Times the current load (see deckLoadMetrics), paired with the document it
  // loaded so the render and extras effects only mark stages for that one —
  // not for a deck swapped in later.
  const loadTimerRef = useRef<{ timer: DeckLoadTimer; pdf: PDFDocumentProxy | null } | null>(null);

  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [pdfUrl, setPdfUrl] = useState("");
  const [filename, setFilename] = useState("");
  const [currentSlide, setCurrentSlide] = useState(1);
  const [viewerSlide, setViewerSlide] = useState<number | null>(null);
  const [totalSlides, setTotalSlides] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  // Following a presenter to a new session (useSessionSuccessor) re-renders
  // this same page under a new id: the old session's error must not stay up.
  const [errorFor, setErrorFor] = useState(id);
  if (errorFor !== id) {
    setErrorFor(id);
    setError("");
  }
  const [blanked, setBlanked] = useState(false);
  // The presenter's zoom into the current slide: the controller's own, or the
  // one a viewer mirrors (lib/audienceZoom.ts).
  const [zoom, setZoom] = useState<AudienceZoom>(NO_ZOOM);

  // Opened from a controller link carrying the passphrase (lib/sessionAuth.ts):
  // sign in with it before joining, so the session lets this window in as the
  // controller rather than demoting it to a viewer.
  const [linkPassphrase, setLinkPassphrase] = useState(() => (requestedRole === "controller" ? readLinkPassphrase() : null));
  // A controller link that didn't sign this window in: a viewer now, asked
  // for the passphrase (with the reason) instead of silently watching.
  const [controlDenied, setControlDenied] = useState<{ reason: string } | null>(null);
  useEffect(() => {
    if (!linkPassphrase) return;
    clearLinkPassphrase();
    let cancelled = false;
    signInWithPassphrase(id!, linkPassphrase)
      .catch((e: unknown) => {
        if (!cancelled) setControlDenied({ reason: e instanceof Error ? e.message : "Authentication failed" });
      })
      .finally(() => {
        if (!cancelled) setLinkPassphrase(null);
      });
    return () => { cancelled = true; };
  }, [linkPassphrase, id]);
  const onControlDenied = useCallback(() => setControlDenied((prev) => prev ?? { reason: "" }), []);

  // Everything extracted from the loaded PDF, re-derived whenever the
  // document is swapped (e.g. after a notes edit). The deck exists as soon as
  // the PDF opens; links and attachments join it once the pages' annotations
  // are read, which the first slide doesn't wait for.
  const [extras, setExtras] = useState<{ pdf: PDFDocumentProxy; extras: DeckExtras } | null>(null);
  useEffect(() => {
    if (!pdf) return;
    let cancelled = false;
    loadDeckExtras(pdf).then((loaded) => {
      if (loadTimerRef.current?.pdf === pdf) loadTimerRef.current.timer.mark("extras");
      if (!cancelled) setExtras({ pdf, extras: loaded });
    });
    return () => { cancelled = true; };
  }, [pdf]);
  const deck = useMemo(
    () => (pdf ? makeDeck(pdf, pdfUrl, filename, extras?.pdf === pdf ? extras.extras : undefined) : null),
    [pdf, pdfUrl, filename, extras]
  );

  // The current slide's container, which a dashboard layout change replaces:
  // rendering follows the element, not just the ref.
  const [currentCanvasRef, currentCanvasEl] = useElementRef<HTMLDivElement>();
  // Object URL backing a local session's PDF, swapped when notes are edited.
  const localUrlRef = useRef("");
  // Resolved during load: true if this presentation's PDF lives in this
  // browser's IndexedDB (local session). null until known.
  const [local, setLocal] = useState<boolean | null>(null);

  const isViewer = role === "viewer";
  const outOfSync = isViewer && viewerSlide !== null;
  const displaySlide = outOfSync ? viewerSlide! : currentSlide;

  const plugins = usePluginHost({
    id: id!,
    local,
    isPresenter: role === "controller",
    pdf,
    currentSlide: displaySlide,
    totalSlides,
  });

  // Latest broadcastable state, for replying to a local window's state_request
  // without re-subscribing the channel on every slide change.
  const stateRef = useLatestRef({
    zoom,
    currentSlide,
    totalSlides,
    blanked,
  });

  // Mirror of pdfUrl for callbacks that must not re-subscribe the socket
  // effect when it changes (a deck replace rewrites it on local sessions).
  const pdfUrlRef = useLatestRef(pdfUrl);
  // Addresses this session's deck has moved on from. An address is never used
  // for a second version, so one that comes up again is old news: the answer to
  // a join can be read before a replacement and arrive after its announcement.
  const pastUrlsRef = useRef(new Set<string>());
  const setDeckUrl = useCallback((next: string) => {
    const prev = pdfUrlRef.current;
    if (prev && prev !== next) pastUrlsRef.current.add(prev);
    // Now, not after the render: the next message may be compared with it first.
    pdfUrlRef.current = next;
    setPdfUrl(next);
  }, [pdfUrlRef]);
  // A synced deck's update that arrived while the first version was loading.
  const pendingDeckRef = useRef<DeckUpdate | null>(null);

  // Deck file watching (File System Access API, Chromium only). When the
  // IndexedDB record carries a handle to the deck's file on disk, the
  // controller polls it and offers a recompile through the header pill —
  // nothing swaps until the presenter clicks. Viewers don't watch: the
  // controller applies the update on everyone's behalf.
  const [deckWatchStatus, setDeckWatchStatus] = useState<DeckWatchStatus | null>(null);
  const watcherRef = useRef<DeckWatcher | null>(null);
  const applyingWatchRef = useRef(false);
  // Auto mode applies from inside the watcher's callback, which captured an
  // older closure; a ref keeps that path on the current applyDeckWatchUpdate.
  const applyDeckWatchUpdateRef = useRef<() => Promise<void>>(async () => {});
  // Bumped when a replace stores a new file handle, so the effect below tears
  // the watcher down and re-reads the record — otherwise watching would stay
  // pinned to the previous file until a reload.
  const [watchedHandleEpoch, setWatchedHandleEpoch] = useState(0);
  // Whether this deck carries a watchable file handle. Until that's known the
  // header shows no live-reload control at all rather than a wrong one.
  // Whether this deck's IndexedDB record carries a handle to a file on disk.
  // Resolved by the watcher effect below; whether that handle is any use right
  // now is a separate, derivable question (see deckWatchable).
  const [deckHasHandle, setDeckHasHandle] = useState(false);
  // How the presenter wants recompiles handled. Chosen at upload (Home's
  // live-reload checkbox), changed from the header, and remembered per deck.
  const [deckWatchMode, setDeckWatchMode] = useState<DeckWatchMode>(() => {
    const stored = lsGetString(deckWatchKey(id!));
    return isDeckWatchMode(stored) ? stored : "prompt";
  });
  const deckWatchModeRef = useLatestRef(deckWatchMode);
  // A detected deck change waiting on the presenter: "watch" from the file
  // watcher (prompt mode only), "remote" from the URL-republish poller. Both
  // replace the deck (dropping edits saved into it here, and what plugins
  // hung off its slides), so both get the same warning.
  const [reloadPrompt, setReloadPrompt] = useState<"watch" | "remote" | null>(null);
  const [applyingWatch, setApplyingWatch] = useState(false);
  // Edits a plugin saved into the deck (e.g. speaker notes) live in the
  // current PDF's bytes, so a recompiled file replaces them. Tracked to warn
  // before that happens.
  const [deckEdited, setDeckEdited] = useState(false);

  // A URL-backed deck's source PDF was republished (remote-version polling
  // below); held until the presenter applies it or the poller replaces it
  // with a newer sighting. Null = nothing pending.
  const [remoteUpdate, setRemoteUpdate] = useState<{ totalSlides: number } | null>(null);
  // Whether pdfUrl points at someone else's host (a URL-backed deck) rather
  // than our own storage. Decides how a changed deck is re-fetched.
  const [externalPdf, setExternalPdf] = useState(false);
  const externalPdfRef = useLatestRef(externalPdf);
  // The republished deck, already downloaded and parsed by the poller to
  // confirm it. Handed to applyDeckUpdate so applying costs no second download.
  const prefetchedDeckRef = useRef<PDFDocumentProxy | null>(null);

  // The settled role, not the requested one: a second controller demoted to
  // viewer by session_state must stop watching too.
  const canWatchDeck = !!local && role === "controller" && isDeckWatchSupported();
  const deckWatchable = canWatchDeck && deckHasHandle;

  useEffect(() => {
    if (!canWatchDeck) return;
    let cancelled = false;
    idbGet(id!)
      .then((rec) => {
        if (cancelled || !rec?.handle) return;
        // The control appears as soon as there's a file to watch, whatever the
        // mode — that's what makes "live reload off" a state you can leave.
        setDeckHasHandle(true);
        if (deckWatchModeRef.current === "off") return;
        const watcher = new DeckWatcher(rec.handle, {
          onStatus: (status) => {
            if (!cancelled) setDeckWatchStatus(status);
          },
          // Signal only — the File seen at detection is re-read at apply time.
          onUpdate: () => {
            if (cancelled) return;
            setDeckWatchStatus("updated");
            // Auto mode swaps without asking; prompt mode puts the decision
            // (and what it costs) in front of the presenter first.
            if (deckWatchModeRef.current === "auto") void applyDeckWatchUpdateRef.current();
            else setReloadPrompt("watch");
          },
        });
        watcherRef.current = watcher;
        void watcher.begin().catch(() => {
          // Unexpected permission-check failure: offer the explicit resume.
          if (!cancelled) setDeckWatchStatus("needs-permission");
        });
      })
      .catch(() => { /* no record, no watcher */ });
    return () => {
      cancelled = true;
      watcherRef.current?.stop();
      watcherRef.current = null;
      setDeckWatchStatus(null);
      setReloadPrompt((p) => (p === "watch" ? null : p));
    };
  }, [canWatchDeck, id, watchedHandleEpoch, deckWatchMode, deckWatchModeRef]);

  // A local deck's controller keeps its slide across a reload (debounced so
  // rapid arrow-key scrubbing doesn't hit synchronous localStorage every tick).
  useEffect(() => {
    if (!local || role !== "controller") return;
    const t = setTimeout(() => lsSetString(slideKey(id!), String(currentSlide)), 250);
    return () => clearTimeout(t);
  }, [currentSlide, local, role, id]);

  // Persist the live-reload choice per deck, so it survives a reload.
  useEffect(() => {
    if (local && role === "controller") lsSetString(deckWatchKey(id!), deckWatchMode);
  }, [deckWatchMode, local, role, id]);

  // Picked from the header's live-reload menu. The effect above persists it,
  // so a mode chosen here survives a controller reload.
  const chooseDeckWatchMode = useCallback((mode: DeckWatchMode) => {
    setDeckWatchMode(mode);
  }, []);

  // The deck swap currently being loaded, if any. A replacement uploaded from
  // this window is announced to it twice — by the upload's own response and by
  // the server's `deck_updated` broadcast, the one every viewer acts on — and
  // both describe the same document. Keyed on that description so whichever
  // announcement lands first starts the swap and the other joins it rather
  // than downloading the same deck a second time. Cleared once the swap
  // settles, so a later announcement is never mistaken for this one.
  const deckSwapRef = useRef<{ key: string; done: Promise<void> } | null>(null);

  // Swap in a replacement deck: announced over the wire (socket `deck_updated`
  // for synced sessions, a BroadcastChannel `deck_update` for local ones) or by
  // the reply to this window's own replace. What plugins retained for the old
  // deck (retain: "deck" — drawings, keyed by slide number, which the new
  // document may renumber) is dropped wholesale, and they hear it's a new
  // document. Slide clamping needs no extra work here: the deck effect
  // adopts the new document's page count once it loads.
  const applyDeckUpdate = useCallback(
    ({ filename, totalSlides, pdfUrl }: DeckUpdate): Promise<void> => {
      if (local === false && !pdfUrlRef.current) {
        // Still loading the version before this one; applied once that's in.
        pendingDeckRef.current = { filename, totalSlides, pdfUrl };
        return Promise.resolve();
      }
      // The version's own address, where the server gives it one. A deck at
      // someone else's URL keeps its address across versions.
      const nextUrl = !local && !externalPdfRef.current ? pdfUrl : undefined;
      if (nextUrl) {
        if (pastUrlsRef.current.has(nextUrl)) return Promise.resolve();
        if (filename) setFilename(filename);
        // Already showing it: the reply to this window's own replace came first.
        if (nextUrl === pdfUrlRef.current) return Promise.resolve();
      }
      const key = nextUrl ?? `${totalSlides}:${filename}`;
      const inFlight = deckSwapRef.current;
      if (inFlight?.key === key) return inFlight.done;

      if (filename) setFilename(filename);
      plugins.host.forgetDeckRetained();
      // Whatever was saved into the deck here lived in the outgoing PDF's bytes.
      setDeckEdited(false);
      setTotalSlides(totalSlides);
      setCurrentSlide((slide) => Math.min(Math.max(slide, 1), totalSlides));
      const done = (async () => {
        try {
          if (local) {
            // Same-browser windows read the fresh record straight from IndexedDB.
            const rec = await idbGet(id!);
            if (!rec) return;
            const bytes = new Uint8Array(await rec.blob.arrayBuffer());
            const doc = await loadPdfData(bytes);
            setPdf(doc);
            const url = URL.createObjectURL(rec.blob);
            if (localUrlRef.current) URL.revokeObjectURL(localUrlRef.current);
            localUrlRef.current = url;
            setPdfUrl(url);
          } else {
            clearCache();
            // The remote-version poller already downloaded and parsed the
            // republished deck to confirm it. When this update is that one,
            // adopt the document it has rather than fetching the same bytes
            // again mid-presentation.
            const prefetched = prefetchedDeckRef.current;
            prefetchedDeckRef.current = null;
            if (prefetched && prefetched.numPages === totalSlides) {
              setPdf(prefetched);
              return;
            }
            destroyPdf(prefetched);
            const doc = nextUrl
              ? await loadPdf(nextUrl)
              : await loadLatestPdf(pdfUrlRef.current, {
                  external: externalPdfRef.current,
                  version: Date.now(),
                });
            // Replaced again while this one was loading.
            if (deckSwapRef.current?.key !== key) {
              destroyPdf(doc);
              return;
            }
            if (nextUrl) setDeckUrl(nextUrl);
            setPdf(doc);
          }
        } catch {
          // Keep showing the previous deck rather than a broken screen; the
          // stored row already describes the new one and a reload recovers.
        }
      })();
      deckSwapRef.current = { key, done };
      void done.finally(() => {
        if (deckSwapRef.current?.done === done) deckSwapRef.current = null;
      });
      return done;
    },
    [local, id, externalPdfRef, pdfUrlRef, plugins.host, setDeckUrl]
  );
  useEffect(() => {
    const pending = pendingDeckRef.current;
    if (!pdf || !pdfUrlRef.current || !pending) return;
    pendingDeckRef.current = null;
    void applyDeckUpdate(pending);
  }, [pdf, pdfUrlRef, applyDeckUpdate]);

  // What a join says about the deck. Usually where it already is; a version
  // this window missed the announcement of is swapped in.
  const followDeck = useCallback(
    (deck: DeckUpdate & { pdfUrl: string }) => {
      if (deck.pdfUrl !== pdfUrlRef.current) void applyDeckUpdate(deck);
    },
    [applyDeckUpdate, pdfUrlRef]
  );

  // The deck's slides are the same, at a new address: keep what's on screen,
  // and load from there next time. A deck still being swapped in is left to
  // finish; if its address is gone by then, useDeckRecovery finds the new one.
  const moveDeck = useCallback(
    (url: string) => {
      if (local !== false || externalPdfRef.current || !pdfUrlRef.current || deckSwapRef.current) return;
      if (!pastUrlsRef.current.has(url)) setDeckUrl(url);
    },
    [local, externalPdfRef, pdfUrlRef, setDeckUrl]
  );

  // Part of a synced deck couldn't be loaded: ask where it is now, and open it
  // there, or again where it was.
  useDeckRecovery(local === false ? pdf : null, async (isCurrent) => {
    const res = await fetch(`/api/sessions/${id}`);
    if (res.status === 404) return; // Ended: the session's own notice covers it.
    if (!res.ok) throw new Error(`Couldn't look up the deck (${res.status})`);
    const session = await res.json();
    if (!isCurrent() || !session.pdfUrl) return;
    if (!session.external && session.pdfUrl !== pdfUrlRef.current) {
      const update = { filename: session.filename, totalSlides: session.total_slides, pdfUrl: session.pdfUrl };
      await applyDeckUpdate(update);
      if (isCurrent() && pdfUrlRef.current !== session.pdfUrl) throw new Error("The deck didn't load");
      return;
    }
    const doc = await loadPdf(session.pdfUrl);
    if (!isCurrent()) {
      destroyPdf(doc);
      return;
    }
    // The same deck, so plugins keep what they hang off it.
    plugins.host.expectDeckEdit();
    clearCache();
    setPdf(doc);
  });

  useEffect(() => {
    let cancelled = false;
    let localUrl = "";
    // Either way this ends in pdf.js: fetch it and start its worker alongside
    // the record/session lookup rather than after it.
    preloadPdf();
    // Nothing is open yet: until it is, updates wait (see applyDeckUpdate).
    pdfUrlRef.current = "";
    pastUrlsRef.current.clear();
    pendingDeckRef.current = null;
    const timer = new DeckLoadTimer();
    if (settledRoleRef.current) timer.settle(settledRoleRef.current);
    loadTimerRef.current = { timer, pdf: null };
    (async () => {
      try {
        // Fast path: the deck was just uploaded in this tab and is already
        // parsed in memory — adopt it without reading 35 MB back from IndexedDB
        // or parsing the PDF a second time.
        const stashedLocal = takeOpenedPdf(id!);
        if (stashedLocal?.blob) {
          if (cancelled) return;
          setLocal(true);
          setCurrentSlide(Math.min(Math.max(Number(lsGetString(slideKey(id!))) || 1, 1), stashedLocal.totalSlides));
          localUrl = URL.createObjectURL(stashedLocal.blob);
          localUrlRef.current = localUrl;
          timer.mark("open");
          timer.describe("local", stashedLocal.pdf.numPages, stashedLocal.blob.size);
          loadTimerRef.current = { timer, pdf: stashedLocal.pdf };
          setPdfUrl(localUrl);
          setPdf(stashedLocal.pdf);
          setFilename(stashedLocal.filename);
          setTotalSlides(stashedLocal.totalSlides);
          return;
        }

        // If the PDF is in this browser's IndexedDB, it's a local session —
        // render it without the server (works offline, independent of the row).
        const rec = await idbGet(id!).catch(() => {
          throw new Error("Couldn't read the presentation from this browser. Private/incognito mode isn't supported — please use a normal window.");
        });
        if (rec) {
          if (cancelled) return;
          setLocal(true);
          // Back on the slide it was on. Restored with `local`, before the
          // effect that saves it can see this deck on slide 1.
          setCurrentSlide(Math.min(Math.max(Number(lsGetString(slideKey(id!))) || 1, 1), rec.totalSlides));
          localUrl = URL.createObjectURL(rec.blob);
          localUrlRef.current = localUrl;
          const bytes = new Uint8Array(await rec.blob.arrayBuffer());
          if (cancelled) return;
          const doc = await loadPdfData(bytes);
          if (cancelled) return;
          timer.mark("open");
          timer.describe("local", doc.numPages, rec.blob.size);
          loadTimerRef.current = { timer, pdf: doc };
          setPdfUrl(localUrl);
          setPdf(doc);
          setFilename(rec.filename);
          setTotalSlides(rec.totalSlides);
          return;
        }

        // A browser-local deck has no server row, so an id of that shape with
        // no record means the deck isn't here — not that the server might know
        // better. Say so instead of waiting out a lookup that can't succeed
        // (and, offline, can't even be attempted).
        if (isLocalDeckId(id!)) {
          throw new Error(LOCAL_ELSEWHERE);
        }
        const res = await fetch(`/api/sessions/${id}`);
        if (!res.ok) throw new Error(SESSION_NOT_FOUND);
        const session = await res.json();
        if (session.local) {
          // Server knows this code, but the PDF only lives on the presenter's device.
          throw new Error(LOCAL_ELSEWHERE);
        }
        if (cancelled) return;
        setLocal(false);
        setExternalPdf(!!session.external);
        // Arriving straight from a replace (Home's recents/re-upload flow) the
        // stored object has new bytes at the same URL, and this browser is the
        // one most likely to have the old copy cached — it had the deck open
        // before. Viewers already in the room don't hit this: they get
        // deck_updated and reload through applyDeckUpdate, which busts too.
        // Keyed by the replace's own timestamp, so a reload of this page reuses
        // the fetch rather than starting another one.
        const targetUrl = replacedAt ? freshPdfUrl(session.pdfUrl, replacedAt) : session.pdfUrl;
        const stashedRemote = !replacedAt ? takeOpenedPdf(session.pdfUrl) : null;
        const doc = stashedRemote?.pdf ?? (await loadPdf(targetUrl));
        if (cancelled) return;
        timer.mark("open");
        // The full length, even while a range-loaded deck is still streaming in.
        void doc.getDownloadInfo().then(({ length }) => timer.describe("server", doc.numPages, length), () => {});
        loadTimerRef.current = { timer, pdf: doc };
        // Store the canonical URL: later reloads append their own version.
        pdfUrlRef.current = session.pdfUrl;
        setPdfUrl(session.pdfUrl);
        setPdf(doc);
        setFilename(session.filename);
        setTotalSlides(session.total_slides);
        setCurrentSlide(session.current_slide);
      } catch (e) {
        if (!cancelled) {
          // Transient download failures are network weather, not bugs; the
          // rest (e.g. pdf.js failing to start its worker) want a stack trace.
          // Nor are a mistyped code or a local deck opened in another
          // browser: those are expected outcomes with their own UI, counted
          // as events rather than reported as errors.
          const message = e instanceof Error ? e.message : "";
          if (message === LOCAL_ELSEWHERE || message === SESSION_NOT_FOUND) {
            track("deck-load-unavailable", { reason: message === LOCAL_ELSEWHERE ? "local-elsewhere" : "not-found" });
          } else if (!isTransient(e)) {
            captureException(e, { where: "deck-load", role: settledRoleRef.current ?? "unknown" });
          }
          setError(
            isTransient(e) ? DOWNLOAD_FAILED : e instanceof Error ? e.message : "Failed to load presentation"
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      clearCache();
      if (localUrlRef.current) URL.revokeObjectURL(localUrlRef.current);
    };
    // replacedAt belongs here: replacing the same deck again from Home routes
    // back to this already-mounted page with a new timestamp, and that has to
    // reload the document rather than leave the previous one on screen.
  }, [id, replacedAt, settledRoleRef, pdfUrlRef]);

  // The loaded document decides the page count: URL-backed decks re-fetch
  // their PDF on every load, so a republished file can change the page count
  // under a value stored at creation time. Adopt the document's count, pull
  // the current slide back into range, and refresh whatever stored count
  // remains (IndexedDB record / session row) so every device agrees.
  useEffect(() => {
    if (!deck) return;
    const docTotal = deck.totalSlides;
    if (totalSlides === docTotal) return;
    // Reconciling with the document itself, which only exists once it has
    // finished loading — there is no render-time value to derive this from.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setTotalSlides(docTotal);
    setCurrentSlide((slide) => Math.min(Math.max(slide, 1), docTotal));
    if (local) {
      idbGet(id!).then((rec) => {
        if (rec && rec.totalSlides !== docTotal) idbPut({ ...rec, totalSlides: docTotal });
      }).catch(() => { /* best effort */ });
    } else if (role === "controller") {
      // Only the controller can correct the stored row; viewers already show
      // the document-derived count either way.
      socket.emit("total_slides_change", { totalSlides: docTotal });
    }
  }, [deck, totalSlides, local, role, id]);

  useEffect(() => {
    if (!filename) return;
    const suffix = role === "controller" ? "Controller" : "Viewer";
    document.title = `${filename} - ${suffix}`;
    return () => { document.title = "Presio"; };
  }, [filename, role]);

  const channelRef = useSessionTransport({
    id,
    // Joining waits for a controller link's sign-in.
    local: linkPassphrase ? null : local,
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
  });

  // Report the settled role to analytics. The `?role=` query param is already
  // in every tracked URL, but Umami's Pages report keys on the path alone, so
  // viewers and controllers collapse into one `/s/:id` row. A custom event
  // gives them their own breakdown. Fires once per role: reconnects re-settle
  // the same value, and only a real change (a controller demoted by
  // controller_replaced) counts as a second data point.
  const trackedRoleRef = useRef("");
  useEffect(() => {
    if (!settledRole) return;
    loadTimerRef.current?.timer.settle(settledRole);
    if (trackedRoleRef.current === settledRole) return;
    trackedRoleRef.current = settledRole;
    track("session-role", { role: settledRole, mode: local ? "local" : "server" });
    if (settledRole === "controller") startRecording();
  }, [settledRole, local]);

  // A deck that failed to open is the one thing a presenter can't work
  // around, so every distinct message is worth a data point.
  useEffect(() => {
    if (error) track("presentation-error", { error, role: requestedRole });
  }, [error, requestedRole]);

  // The canvas is rendered at the container's pixel size, so anything that
  // changes that size or scale — entering fullscreen, dragging the viewer onto
  // a projector, browser zoom, a move to a differently scaled monitor — has to
  // re-render, or the slide stays an upscaled canvas from the old size.
  const view = useRenderTargetSize(currentCanvasEl, !!deck);

  // A viewer zoomed in by the presenter renders the page sharper, in two
  // steps so a pinch doesn't re-render it on every frame.
  const renderScale = isViewer && !outOfSync && zoom.scale >= 1.5 ? 2 : 1;

  useEffect(() => {
    if (!pdf || !currentCanvasEl || !view.width) return;
    const container = currentCanvasEl;
    // A rapid slide change could otherwise leave a stale page on screen —
    // with plugins' layers already showing the new slide over it.
    return renderPageInto(container, pdf, displaySlide, { targetWidth: view.width * renderScale, targetHeight: view.height * renderScale }, {
      // The slide shown leads: the ones either side render ahead at its size.
      focus: true,
      ahead: SLIDE_AHEAD,
      // Where media goes, the page's placeholder is masked until the media
      // is on screen, so it never flashes first; the page itself shows at once.
      cover: plugins.host.pageCover(displaySlide),
      onPainted: () => {
        if (loadTimerRef.current?.pdf === pdf) loadTimerRef.current.timer.mark("paint");
      },
    });
    // The container comes and goes with the view (and card) that owns it:
    // render into whichever one is mounted now.
  }, [pdf, displaySlide, currentCanvasEl, view.width, view.height, renderScale, plugins.host]);

  // Mirror a local state change outward: always to other same-browser windows
  // (BroadcastChannel) and, for synced sessions, to the server (socket). The
  // channel message `type` and the socket `event` intentionally differ — the
  // server echoes a *_update broadcast in response to a *_change/control emit.
  const broadcast = useCallback(
    (
      channelMsg: { type: string; payload?: unknown },
      socketEmit?: { event: string; payload?: unknown }
    ) => {
      if (!local && socketEmit) socket.emit(socketEmit.event, socketEmit.payload);
      channelRef.current?.postMessage(channelMsg);
    },
    [local, channelRef]
  );

  // The controller's zoom into the slide, shown to the audience unless the
  // presenter turned that off. Sent at most every ZOOM_SEND_MS while a pinch
  // runs, and always where it ends.
  const [shareZoom] = useSetting("present.shareZoom");
  const zoomSend = useRef<{ own: AudienceZoom; sent: AudienceZoom; last: number; timer?: ReturnType<typeof setTimeout> }>({
    own: NO_ZOOM,
    sent: NO_ZOOM,
    last: 0,
  });
  const flushZoom = useCallback(() => {
    const st = zoomSend.current;
    st.timer = undefined;
    const out = shareZoom ? st.own : NO_ZOOM;
    if (sameAudienceZoom(out, st.sent)) return;
    st.sent = out;
    st.last = performance.now();
    setZoom(out);
    broadcast({ type: "zoom_update", payload: out }, { event: "zoom_change", payload: out });
  }, [broadcast, shareZoom]);
  const onZoomChange = useCallback(
    (next: AudienceZoom) => {
      const st = zoomSend.current;
      st.own = next;
      if (st.timer) return;
      const wait = ZOOM_SEND_MS - (performance.now() - st.last);
      if (wait <= 0) flushZoom();
      else st.timer = setTimeout(flushZoom, wait);
    },
    [flushZoom]
  );
  // The session's zoom came from elsewhere — what the server held when this
  // controller (re)joined, from before a reload or a blip — or the setting
  // changed: put the audience back on this controller's.
  useEffect(() => {
    if (role !== "controller") return;
    const st = zoomSend.current;
    if (zoom !== st.sent) st.sent = zoom;
    if (!st.timer) flushZoom();
  }, [role, zoom, flushZoom]);
  useEffect(() => () => clearTimeout(zoomSend.current.timer), []);

  // No dimming or sleeping while a deck is up, on either end (issue #172).
  const [keepAwake] = useSetting("present.keepAwake");
  useWakeLock(keepAwake && !!deck);

  // Opening a deck isn't presenting it. A few slide changes is the signal
  // that a talk actually happened, counted once per page.
  const slideChangesRef = useRef(0);
  const goTo = useCallback(
    (slide: number) => {
      if (slide < 1 || slide > totalSlides) return;
      broadcast(
        { type: "slide_update", payload: { slideNumber: slide } },
        { event: "slide_change", payload: { slideNumber: slide } }
      );
      setCurrentSlide(slide);
      if (++slideChangesRef.current === 3) track("present", { mode: local ? "local" : "server", slides: totalSlides });
    },
    [totalSlides, broadcast, local]
  );

  const viewerGoTo = useCallback(
    (slide: number) => {
      // Local viewers always follow the controller — no independent navigation.
      if (local) return;
      if (slide < 1 || slide > totalSlides) return;
      setViewerSlide(slide);
    },
    [totalSlides, local]
  );

  const resync = useCallback(() => setViewerSlide(null), []);

  const syncAll = useCallback(() => { if (!local) socket.emit("sync_all"); }, [local]);

  const endPresentation = useCallback(async () => {
    if (local) {
      await idbDelete(id!).catch(() => { /* ignore */ });
      lsRemove(slideKey(id!));
      channelRef.current?.postMessage({ type: "session_ended" });
    } else {
      await endSession(id!);
    }
    navigate("/", { replace: true });
  }, [local, id, navigate, channelRef]);

  // Authorization for rewriting a synced deck's stored PDF. The server accepts
  // either the presentation's controller token or the logged-in owner's bearer
  // token, so send whichever this browser has — and both when it has both.
  //
  // Sending only the bearer token used to be enough for the common case and
  // wrong for one that matters: a signed-in presenter who took control by
  // passphrase isn't the owner, so their token doesn't authorize the write and
  // the controller token that would was never sent.
  const pdfWriteAuth = useCallback(() => controllerHeaders(id!), [id]);

  // Remote republish watching for URL-backed decks (lib/remoteDeckPoller.ts):
  // the controller of a deck loaded from someone else's URL offers a
  // republished version through the header pill.
  useEffect(() => {
    if (local !== false || role !== "controller") return;
    const base = pdfUrlRef.current;
    if (!base || base.startsWith("blob:")) return;
    const stop = watchRemoteDeck({
      sessionId: id!,
      pdfUrl: base,
      headers: pdfWriteAuth,
      onUpdate: (doc) => {
        // Keep it: if the presenter applies this update, applyDeckUpdate
        // adopts the document instead of downloading the same bytes again.
        destroyPdf(prefetchedDeckRef.current);
        prefetchedDeckRef.current = doc;
        setRemoteUpdate({ totalSlides: doc.numPages });
        setReloadPrompt("remote");
      },
    });
    return () => {
      stop();
      destroyPdf(prefetchedDeckRef.current);
      prefetchedDeckRef.current = null;
    };
  }, [local, role, id, pdfUrl, pdfWriteAuth, pdfUrlRef]);

  // Pill click: announce the republished deck for controller and viewers via
  // the server's deck_updated broadcast — every client (this one included)
  // cache-busts the URL and reloads through the ordinary deck_updated path.
  const applyRemoteDeckUpdate = useCallback(async () => {
    if (!remoteUpdate || applyingWatch) return;
    setApplyingWatch(true);
    try {
      const authHeaders = await pdfWriteAuth();
      const res = await fetch(`/api/sessions/${id}/deck-refreshed`, {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ total_slides: remoteUpdate.totalSlides }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || "Failed to apply the updated deck");
      }
      setRemoteUpdate(null);
      setReloadPrompt(null);
    } catch (e) {
      window.alert(e instanceof Error ? e.message : "Failed to apply the updated deck");
    } finally {
      setApplyingWatch(false);
    }
  }, [remoteUpdate, applyingWatch, id, pdfWriteAuth]);

  // Save an edited PDF over the deck (a plugin's presio.deck.save), then swap
  // in the updated document so further edits build on it. Local sessions
  // update IndexedDB; synced ones re-upload to the owner's stored PDF. Only
  // edits in place: a different page count is a replace, not an edit.
  const saveDeck = useCallback(
    async (updated: Uint8Array) => {
      if (!pdf) throw new Error("The deck hasn't loaded yet");
      // A copy: pdf.js transfers what it's given to its worker, detaching it.
      const doc = await loadPdfData(updated.slice()).catch(() => {
        throw new Error("That isn't a PDF Presio can open");
      });
      if (doc.numPages !== pdf.numPages) {
        throw new Error("An edited deck must keep the same slides");
      }
      // Coerce to a plain ArrayBuffer slice so Blob's BlobPart typing is happy.
      const buf = updated.buffer.slice(
        updated.byteOffset,
        updated.byteOffset + updated.byteLength
      ) as ArrayBuffer;
      const blob = new Blob([buf], { type: "application/pdf" });

      if (local) {
        const rec = await idbGet(id!);
        if (rec) await idbPut({ ...rec, blob });
      } else {
        // Synced deck: re-upload to its server copy.
        const authHeaders = await pdfWriteAuth();
        const form = new FormData();
        form.append("pdf", blob, `${filename || "presentation"}.pdf`);
        const res = await fetch(`/api/sessions/${id}/pdf`, {
          method: "POST",
          headers: authHeaders,
          body: form,
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || "Failed to save the deck");
        // Where the saved version is, when that's a new address.
        if (typeof body.pdfUrl === "string" && body.pdfUrl) moveDeck(body.pdfUrl);
      }

      // These edits live in this PDF's bytes, so a recompiled file would drop
      // them. Remembered so the live-reload prompt can say so.
      setDeckEdited(true);

      // Same pages, edited: plugins keep what they hang off them.
      plugins.host.expectDeckEdit();
      setPdf(doc);
      if (local) {
        const url = URL.createObjectURL(blob);
        if (localUrlRef.current) URL.revokeObjectURL(localUrlRef.current);
        localUrlRef.current = url;
        setPdfUrl(url);
      }
    },
    [pdf, local, id, filename, pdfWriteAuth, plugins.host, moveDeck]
  );
  useEffect(() => {
    plugins.host.setDeckWriter(role === "controller" ? saveDeck : null);
  }, [plugins.host, role, saveDeck]);

  // Replace this presentation's PDF with a new file, keeping the session id,
  // code, controller token and passphrase. Mirrors saveNotes' local/synced
  // fork: local decks swap the IndexedDB record in place (nothing uploads);
  // synced ones re-upload to their stored object and let the server's
  // deck_updated broadcast drive the document swap on every client.
  const replacePdf = useCallback(
    async (file: File, handle?: FileSystemFileHandle) => {
      if (local === null) return;
      const { blob, sha256, filename, totalSlides, generator } = await readPdfFile(file);

      if (local) {
        const rec = await idbGet(id!);
        if (!rec) throw new Error("This presentation is no longer in this browser");
        // A handle passed along (picked via showOpenFilePicker or read from
        // the watched file itself) replaces the stored one, so watching
        // follows the new file; without one the existing handle stays.
        await idbPut({ ...rec, blob, filename, totalSlides, sha256, ...(handle ? { handle } : {}) });
        channelRef.current?.postMessage({
          type: "deck_update",
          payload: { filename, totalSlides },
        });
        await applyDeckUpdate({ filename, totalSlides });
      } else {
        const authHeaders = await pdfWriteAuth();
        const form = new FormData();
        form.append("pdf", blob, `${filename}.pdf`);
        form.append("filename", filename);
        const res = await fetch(`/api/sessions/${id}/pdf`, {
          method: "POST",
          headers: authHeaders,
          body: form,
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(body.error || "Failed to replace the PDF");
        }
        // Swap the new deck in from this reply rather than waiting for the
        // server's `deck_updated` broadcast to come back around to us. That
        // broadcast is what moves the viewers, and it usually moves this
        // window too — but it is a single fire-and-forget message to the one
        // socket that just spent the upload saturating its connection, and a
        // missed one has no recovery: nothing re-announces a deck, so the
        // presenter stayed on the old slides until a manual reload while every
        // viewer had already moved on. Applying here needs no socket at all,
        // and the broadcast, when it does arrive, joins this same swap.
        await applyDeckUpdate({
          // The server's spelling of both, so the broadcast describing this
          // replace produces the identical key and coalesces with it.
          filename: typeof body.filename === "string" && body.filename ? body.filename : filename,
          totalSlides: typeof body.totalSlides === "number" ? body.totalSlides : totalSlides,
          pdfUrl: typeof body.pdfUrl === "string" && body.pdfUrl ? body.pdfUrl : undefined,
        });
      }

      track("deck-replace", {
        size: file.size,
        slides: totalSlides,
        mode: local ? "local" : "server",
        ...generator,
      });
      // A replace writes IndexedDB, never the file on disk, so the watcher's
      // reference point is still valid. What can change is *which* file is
      // watched: a pick that came with its own handle replaced the stored one,
      // so restart the watcher against it.
      if (handle) setWatchedHandleEpoch((n) => n + 1);
    },
    [local, id, applyDeckUpdate, pdfWriteAuth, channelRef]
  );

  // Pill click: swap the detected recompile in for controller and viewers via
  // the ordinary replace path (one presenter-side decision for everyone).
  const applyDeckWatchUpdate = useCallback(async () => {
    const watcher = watcherRef.current;
    if (!watcher || applyingWatchRef.current) return;
    applyingWatchRef.current = true;
    setApplyingWatch(true);
    try {
      // Read the file as it is *now*: the version detected a moment ago has
      // usually been rewritten again by a watch-mode build, and its bytes no
      // longer read back.
      const update = await watcher.takeUpdate();
      if (!update) {
        window.alert("The deck file is still being written. Try again in a moment.");
        return;
      }
      await replacePdf(update.file);
      // Only move the reference point once the swap actually took, so a failed
      // replace leaves the update pending and the pill clickable.
      watcher.adopt(update.meta);
      setDeckWatchStatus("watching");
      setReloadPrompt(null);
    } catch (e) {
      window.alert(e instanceof Error ? e.message : "Failed to replace the PDF");
    } finally {
      applyingWatchRef.current = false;
      setApplyingWatch(false);
    }
  }, [replacePdf]);
  // The watcher holds this callback for as long as it runs, so it reads the
  // current one through a ref rather than being re-armed on every render.
  useEffect(() => {
    applyDeckWatchUpdateRef.current = applyDeckWatchUpdate;
  }, [applyDeckWatchUpdate]);



  // Explicit re-grant after a reload dropped the permission. Runs from the
  // pill's click, which is the user gesture requestPermission() needs.
  const resumeDeckWatch = useCallback(() => {
    void watcherRef.current?.resume();
  }, []);

  // A viewer whose session is gone waits for the presenter's next one.
  const sessionEnded = useSessionSuccessor(id, sharingAvailable && !!error && local !== true && requestedRole === "viewer");
  // A code that never existed was most likely mistyped.
  const suggestedCode = useCodeSuggestion(id, sharingAvailable && error === SESSION_NOT_FOUND && !sessionEnded && requestedRole === "viewer");

  if (loading || (!error && !deck)) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <p className="text-muted-foreground">Loading presentation...</p>
      </div>
    );
  }

  if (error === LOCAL_ELSEWHERE) {
    return <LocalDeckElsewhere requestedRole={requestedRole} />;
  }

  if (error) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-4 p-4">
        <Card className="w-full max-w-sm">
          <CardContent className="pt-6 space-y-4 text-center">
            <p className="text-3xl">😕</p>
            <div className="space-y-1">
              <h2 className="text-lg font-semibold">{sessionEnded ? SESSION_ENDED : error}</h2>
              <p className="text-sm text-muted-foreground">
                {sessionEnded
                  ? "Keep this page open: if the presenter starts a new session, you'll be taken there automatically."
                  : error === DOWNLOAD_FAILED
                    ? "The connection dropped while the slides were loading. Large decks on a busy network can take a few tries."
                    : !sharingAvailable
                    ? "This version of Presio can't open shared presentations yet."
                    : "The presentation may have expired or been ended by the presenter."}
              </p>
            </div>
            {error === DOWNLOAD_FAILED && (
              <Button className="w-full" onClick={() => window.location.reload()}>
                Try again
              </Button>
            )}
            {suggestedCode && (
              <Button asChild className="w-full">
                <Link to={`/s/${suggestedCode}?role=viewer`} replace onClick={() => track("join-code-suggestion")}>
                  Did you mean <span className="font-mono font-bold tracking-widest">{suggestedCode}</span>?
                </Link>
              </Button>
            )}
            <Button asChild className="w-full" variant={suggestedCode || error === DOWNLOAD_FAILED ? "outline" : "default"}>
              <Link to="/">Back to Home</Link>
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (role === "viewer") {
    return (
      <ViewerView
        id={id!}
        local={!!local}
        deck={deck!}
        canvasRef={currentCanvasRef}
        blanked={blanked}
        currentSlide={displaySlide}
        outOfSync={outOfSync}
        onViewerGoTo={viewerGoTo}
        onResync={resync}
        zoom={outOfSync ? NO_ZOOM : zoom}
        controlDenied={controlDenied}
        plugins={plugins}
      />
    );
  }

  return (
    <>
      {reloadPrompt && (
        <ConfirmDeckReloadDialog
          filename={filename}
          source={reloadPrompt}
          deckEdited={deckEdited}
          busy={applyingWatch}
          onConfirm={reloadPrompt === "watch" ? applyDeckWatchUpdate : applyRemoteDeckUpdate}
          // Dismissed, not declined: the header keeps the "Deck updated" chip
          // so the update can still be applied when the moment is right.
          onClose={() => setReloadPrompt(null)}
        />
      )}
      <ControllerView
        id={id!}
        local={!!local}
        deck={deck!}
        currentSlide={currentSlide}
        onGoTo={goTo}
        onSyncAll={syncAll}
        onEnd={endPresentation}
        onSynced={() => setLocal(false)}
        onReplacePdf={replacePdf}
        currentCanvasRef={currentCanvasRef}
        currentCanvasEl={currentCanvasEl}
        blanked={blanked}
        filename={filename}
        deckWatchMode={deckWatchable ? deckWatchMode : null}
        deckWatchStatus={deckWatchStatus}
        onDeckWatchModeChange={chooseDeckWatchMode}
        onDeckWatchApply={applyDeckWatchUpdate}
        onDeckWatchResume={resumeDeckWatch}
        remoteDeckUpdate={!!remoteUpdate}
        onRemoteDeckApply={applyRemoteDeckUpdate}
        onBlankToggle={() => {
          const next = !blanked;
          // Server mode learns the new state from the socket echo; local mode has
          // no echo (BroadcastChannel doesn't deliver to the sender), so set it here.
          if (local) setBlanked(next);
          broadcast({ type: "blank_update", payload: { blanked: next } }, { event: "blank_toggle" });
        }}
        onZoomChange={onZoomChange}
        plugins={plugins}
      />
    </>
  );
}
