// A handout (/h/:id): a deck someone shared by link, paged through here on
// one's own — no presenter, no live session. The slide fills the window, with
// everything the deck carries running (media, animations, links, the plugins
// it was shared with, as an audience device runs them; see useHandoutHost).
// Arrows, Space, swipes and taps (left half back, right half on) move
// through it, stepping through an animation's keyframes first. A small
// overlay — where you are, Download PDF, Open in Presio — fades out while the
// pointer rests and comes back when it moves or the screen is touched.

import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ChevronLeft, ChevronRight, Download, ExternalLink } from "lucide-react";
import { clearCache, destroyPdf, loadPdf, preloadPdf, renderPageInto, SLIDE_AHEAD } from "@/lib/pdf";
import { loadDeckExtras, makeDeck, type Deck } from "@/lib/deck";
import { fetchHandout, type HandoutInfo } from "@/lib/handouts";
import { appOrigin } from "@/lib/origins";
import { DEFAULT_KEYMAP, isEditableTarget, matchesBinding } from "@/lib/keymap";
import { nextSectionStart, prevSectionStart } from "@/lib/sections";
import { useAppCommands, slideArg, type AppCommand } from "@/lib/commands";
import { useHandoutHost } from "@/lib/plugins/useHandoutHost";
import { useDeckDownload } from "@/hooks/useDeckDownload";
import { useDeckRecovery } from "@/hooks/useDeckRecovery";
import { useElementRef } from "@/hooks/useElementRef";
import { useRenderTargetSize } from "@/hooks/useRenderTargetSize";
import { LinkOverlay } from "@/components/LinkOverlay";
import { SlideLayers } from "@/components/plugins/SlideLayers";
import { ViewerPluginLayer } from "@/components/plugins/ViewerPluginLayer";
import { ViewerSheets, ViewerToolbar } from "@/components/plugins/ViewerPlugins";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/** How long the overlay stays after the pointer last moved (ms). */
const OVERLAY_MS = 2500;
// A touch that moves less than this is a tap; one that moves more sideways
// than down, and at least SWIPE_PX, is a swipe.
const TAP_SLOP_PX = 10;
const SWIPE_PX = 50;
const TAP_MS = 500;
// Pointer input on these belongs to them, never to paging.
const INTERACTIVE = "button, a, input, textarea, select, [role='button'], [data-handout-overlay]";

/** The slide in the URL's hash (#12), so a reload stays and a link can point at one. */
function slideFromHash(): number {
  const n = parseInt(window.location.hash.replace(/^#/, ""), 10);
  return Number.isFinite(n) && n >= 1 ? n : 1;
}

export default function Handout() {
  const { id = "" } = useParams<{ id: string }>();
  const [info, setInfo] = useState<HandoutInfo | null>(null);
  const [deck, setDeck] = useState<Deck | null>(null);
  const [error, setError] = useState("");
  const [slide, setSlide] = useState(slideFromHash);

  // --- The deck ---
  useEffect(() => {
    let cancelled = false;
    let opened: Deck["pdf"] | null = null;
    preloadPdf();
    (async () => {
      try {
        const handout = await fetchHandout(id);
        if (cancelled) return;
        setInfo(handout);
        document.title = `${handout.filename} · Presio`;
        const pdf = await loadPdf(handout.pdfUrl);
        if (cancelled) {
          destroyPdf(pdf);
          return;
        }
        opened = pdf;
        setDeck(makeDeck(pdf, handout.pdfUrl, handout.filename));
        const extras = await loadDeckExtras(pdf);
        if (!cancelled) setDeck(makeDeck(pdf, handout.pdfUrl, handout.filename, extras));
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "Couldn't open this handout");
      }
    })();
    return () => {
      cancelled = true;
      clearCache();
      destroyPdf(opened);
    };
  }, [id]);

  const total = deck?.totalSlides ?? 0;
  const current = total ? Math.min(Math.max(1, slide), total) : 1;

  useEffect(() => {
    if (total) window.history.replaceState(window.history.state, "", `#${current}`);
  }, [current, total]);

  const plugins = useHandoutHost({ id, pdf: deck?.pdf ?? null, snapshot: info?.plugins ?? null, currentSlide: current, totalSlides: total });
  const host = plugins.host;

  // Part of the deck couldn't be loaded: it was replaced since (its old file is
  // gone), or the network was. Open what the link points at now.
  useDeckRecovery(deck?.pdf ?? null, async (isCurrent) => {
    const handout = await fetchHandout(id);
    const pdf = await loadPdf(handout.pdfUrl);
    if (!isCurrent()) {
      destroyPdf(pdf);
      return;
    }
    if (handout.pdfUrl === deck?.url) host.expectDeckEdit();
    clearCache();
    setInfo(handout);
    setDeck(makeDeck(pdf, handout.pdfUrl, handout.filename));
    const extras = await loadDeckExtras(pdf).catch(() => null);
    if (extras) setDeck((d) => (d?.pdf === pdf ? makeDeck(pdf, handout.pdfUrl, handout.filename, extras) : d));
  });

  const goTo = useCallback((n: number) => setSlide(Math.min(Math.max(1, n), total || 1)), [total]);
  // Next / previous: a plugin's own step on the slide first (an animation's
  // keyframes), else the slide.
  const step = useCallback(
    (direction: "next" | "prev") => {
      if (host.takeStep(direction)) return;
      setSlide((s) => Math.min(Math.max(1, (total ? Math.min(s, total) : s) + (direction === "next" ? 1 : -1)), total || 1));
    },
    [host, total]
  );

  // What plugins may run (presio.commands.execute): a step's "no step left,
  // move the slide" lands here.
  const appCommands: AppCommand[] = [
    { id: "nextSlide", title: "Next slide", exposed: true, hidden: true, run: () => goTo(current + 1) },
    { id: "prevSlide", title: "Previous slide", exposed: true, hidden: true, run: () => goTo(current - 1) },
    { id: "firstSlide", title: "First slide", exposed: true, hidden: true, run: () => goTo(1) },
    { id: "lastSlide", title: "Last slide", exposed: true, hidden: true, run: () => goTo(total) },
    { id: "goToSlide", title: "Go to slide", exposed: true, hidden: true, run: (args) => goTo(slideArg(args)) },
  ];
  useAppCommands(host, appCommands);

  // --- The overlay ---
  const [overlay, setOverlay] = useState(true);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoveringOverlay = useRef(false);
  // Arming the countdown is apart from showing it, so mounting starts the
  // clock without a state update: the overlay starts out shown.
  const armHide = useCallback(() => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => {
      if (!hoveringOverlay.current) setOverlay(false);
    }, OVERLAY_MS);
  }, []);
  const showOverlay = useCallback(() => {
    setOverlay(true);
    armHide();
  }, [armHide]);
  useEffect(() => {
    armHide();
    const onMove = (e: PointerEvent) => {
      // A touch that's only moving (a swipe) shows it on its own pointerdown.
      if (e.pointerType === "mouse") showOverlay();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerdown", showOverlay);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerdown", showOverlay);
      if (hideTimer.current) clearTimeout(hideTimer.current);
    };
  }, [armHide, showOverlay]);

  // --- Keys ---
  const sections = deck?.sections;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target) || e.ctrlKey || e.metaKey) return;
      const plain = !e.altKey;
      const s = sections ?? [];
      if (matchesBinding(e, DEFAULT_KEYMAP.nextSlide) || (plain && e.key === "ArrowDown")) {
        e.preventDefault();
        step(e.shiftKey && e.key === " " ? "prev" : "next");
        return;
      }
      if (matchesBinding(e, DEFAULT_KEYMAP.prevSlide) || (plain && e.key === "ArrowUp") || (plain && e.shiftKey && e.key === " ")) {
        e.preventDefault();
        step("prev");
        return;
      }
      const to =
        matchesBinding(e, DEFAULT_KEYMAP.firstSlide) || (plain && e.key === "Home") ? 1
        : matchesBinding(e, DEFAULT_KEYMAP.lastSlide) || (plain && e.key === "End") ? total
        : matchesBinding(e, DEFAULT_KEYMAP.nextSection) ? nextSectionStart(s, current)
        : matchesBinding(e, DEFAULT_KEYMAP.prevSection) ? prevSectionStart(s, current)
        : undefined;
      if (to === undefined) return;
      e.preventDefault();
      if (to !== null) goTo(to);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [current, total, sections, goTo, step]);

  // --- Taps and swipes ---
  const [stageRef, stageEl] = useElementRef<HTMLDivElement>();
  useEffect(() => {
    if (!stageEl) return;
    let start: { id: number; x: number; y: number; t: number } | null = null;
    const onDown = (e: PointerEvent) => {
      if (!e.isPrimary || e.button > 0) {
        start = null;
        return;
      }
      if (e.target instanceof Element && e.target.closest(INTERACTIVE)) return;
      start = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now() };
    };
    const onUp = (e: PointerEvent) => {
      const s = start;
      start = null;
      if (!s || s.id !== e.pointerId) return;
      const dx = e.clientX - s.x;
      const dy = e.clientY - s.y;
      if (e.pointerType !== "mouse" && Math.abs(dx) >= SWIPE_PX && Math.abs(dx) > Math.abs(dy)) {
        step(dx < 0 ? "next" : "prev");
        return;
      }
      if (performance.now() - s.t > TAP_MS || Math.hypot(dx, dy) > TAP_SLOP_PX) return;
      const rect = stageEl.getBoundingClientRect();
      step(e.clientX < rect.left + rect.width / 2 ? "prev" : "next");
    };
    const onCancel = () => {
      start = null;
    };
    stageEl.addEventListener("pointerdown", onDown);
    stageEl.addEventListener("pointerup", onUp);
    stageEl.addEventListener("pointercancel", onCancel);
    return () => {
      stageEl.removeEventListener("pointerdown", onDown);
      stageEl.removeEventListener("pointerup", onUp);
      stageEl.removeEventListener("pointercancel", onCancel);
    };
  }, [stageEl, step]);

  // --- The page ---
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const [canvasEl, setCanvasEl] = useState<HTMLDivElement | null>(null);
  const setCanvas = useCallback((el: HTMLDivElement | null) => {
    canvasRef.current = el;
    setCanvasEl(el);
  }, []);
  const size = useRenderTargetSize(canvasEl, !!deck);
  useEffect(() => {
    if (!deck || !canvasEl || !size.width) return;
    const opts = { targetWidth: size.width, targetHeight: size.height };
    return renderPageInto(canvasEl, deck.pdf, current, opts, {
      // The slides either side render ahead at this size, so paging shows
      // them at once.
      focus: true,
      ahead: SLIDE_AHEAD,
      // Where media goes, the placeholder is masked until the media shows.
      cover: host.pageCover(current),
    });
  }, [deck, current, canvasEl, size.width, size.height, host]);

  const { busy: downloading, download } = useDeckDownload(
    deck ?? ({ filename: info?.filename ?? "slides" } as Deck),
    host
  );

  if (error) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-4 p-4">
        <Card className="w-full max-w-sm">
          <CardContent className="pt-6 space-y-4 text-center">
            <h2 className="text-lg font-semibold">{error}</h2>
            <Button asChild className="w-full">
              <Link to="/">Go to Presio</Link>
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const fade = overlay ? "opacity-100" : "opacity-0 pointer-events-none";
  const openUrl = `${appOrigin}/h/${encodeURIComponent(id)}/open?slide=${current}`;

  return (
    <div
      ref={stageRef}
      data-testid="handout"
      className="fixed inset-0 bg-black select-none touch-pan-y pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]"
      style={{ cursor: overlay ? "default" : "none" }}
    >
      <div className="relative w-full h-full overflow-hidden">
        <div ref={setCanvas} data-testid="handout-slide" data-slide={current} className="absolute inset-0" />
        {deck && (
          <>
            <SlideLayers plugins={plugins} slide={current} mode="live" containerRef={canvasRef} />
            <LinkOverlay canvasContainerRef={canvasRef} links={deck.linksBySlide.get(current) ?? []} onGoToSlide={goTo} />
          </>
        )}
        {!deck && <p className="absolute inset-0 grid place-items-center text-sm text-white/50">Opening…</p>}
      </div>

      <ViewerPluginLayer host={host} plugins={plugins.plugins} />
      <ViewerSheets host={host} plugins={plugins.plugins} />

      {/* Plugins' buttons for the audience, top right. */}
      <div data-handout-overlay className={cn("absolute top-3 right-3 flex items-center gap-2 transition-opacity duration-300", fade)}>
        <ViewerToolbar host={host} plugins={plugins.plugins} />
      </div>

      <div
        data-handout-overlay
        onPointerEnter={() => (hoveringOverlay.current = true)}
        onPointerLeave={() => (hoveringOverlay.current = false)}
        className={cn(
          "absolute left-1/2 -translate-x-1/2 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-40 flex items-center gap-1 rounded-full bg-black/70 text-white backdrop-blur px-1.5 py-1 shadow-lg transition-opacity duration-300 max-w-[calc(100vw-1rem)]",
          fade
        )}
      >
        <button
          type="button"
          aria-label="Previous slide"
          className="p-2 rounded-full hover:bg-white/10 disabled:opacity-30 cursor-pointer"
          disabled={current <= 1}
          onClick={() => step("prev")}
        >
          <ChevronLeft size={18} />
        </button>
        <span className="tabular-nums text-sm px-1 whitespace-nowrap" data-testid="handout-position">
          {current} / {total || "–"}
        </span>
        <button
          type="button"
          aria-label="Next slide"
          className="p-2 rounded-full hover:bg-white/10 disabled:opacity-30 cursor-pointer"
          disabled={!total || current >= total}
          onClick={() => step("next")}
        >
          <ChevronRight size={18} />
        </button>
        <span className="w-px h-5 bg-white/20 mx-1" />
        <button
          type="button"
          data-testid="handout-download"
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-sm hover:bg-white/10 disabled:opacity-50 cursor-pointer whitespace-nowrap"
          disabled={!deck || downloading}
          onClick={() => void download("everything")}
          title="Download PDF"
        >
          <Download size={16} />
          <span className="hidden sm:inline">{downloading ? "Preparing…" : "Download PDF"}</span>
        </button>
        <a
          href={openUrl}
          data-testid="handout-open"
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-sm bg-white text-black hover:bg-white/90 whitespace-nowrap"
          title="Open this deck in your own Presio, to present it"
        >
          <ExternalLink size={16} />
          <span>Open in Presio</span>
        </a>
      </div>
    </div>
  );
}
