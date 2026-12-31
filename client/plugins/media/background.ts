// The presenter's hidden surface: posters for every slide's media (so Next
// Slide and the thumbnails show them), how many keyframes each slide has (shown
// in the same places), autoplay on arriving at a slide, the
// keyboard shortcuts, and baking media into a downloaded PDF.

import { isHtml, isPlayable, readPlacements, release, type Placement, type Placements } from "./placements";
import { expectedKeyframes, watchKeyframes } from "./html-poster";
import { poster } from "./posters";
import { parseState, parseTime, sendState, type MediaState, type TimeMessage } from "./protocol";

// How long a time sample says whether an item is playing.
const SAMPLE_FRESH_MS = 2000;

export function runBackground() {
  let placements: Placements = new Map();
  let loaded = false;
  let state: MediaState | null = null;
  let lastTime: (TimeMessage & { at: number }) | null = null;

  presio.messages.onMessage(({ type, payload }) => {
    if (type === "state") state = parseState(payload) ?? state;
    else if (type === "time") {
      const time = parseTime(payload);
      if (time) lastTime = { ...time, at: Date.now() };
    }
  });

  const onSlide = () => placements.get(presio.slide.current) ?? [];

  // A new slide starts with its autoplay item playing (on every screen, in
  // time with this one), or with nothing.
  const enterSlide = () => {
    const auto = onSlide().find((p) => p.autoplay);
    state = sendState(presio.slide.current, auto?.id ?? null, auto ? "play" : "pause", state);
  };

  // How many keyframes next steps through on each slide: those of the first
  // item with any, the one it steps unless another is used (slide.ts).
  let countsKey = "";
  const reportKeyframes = () => {
    if (!presio.supports("stepCounts")) return;
    const counts = [...placements].flatMap(([slide, list]) => {
      const count = list.map((p) => expectedKeyframes(p).length).find((n) => n > 0);
      return count ? [{ slide, count }] : [];
    });
    const key = JSON.stringify(counts);
    if (key === countsKey) return;
    countsKey = key;
    presio.slide.setStepCounts(counts);
  };
  // An animation's page declares its own once its poster is being made.
  watchKeyframes(reportKeyframes);

  // Generate posters lazily in priority order around the current slide (next
  // slide first for NextSlideCard), pausing on slide changes so offscreen
  // HTML poster iframes and video decoders never fight live transitions or
  // rapid scrubbing.
  let posterGen = 0;
  let lastActivityAt = 0;
  const completedPosters = new Set<number>();
  let posterRunning = false;

  const nextPosterSlide = (): number | null => {
    const cur = presio.slide.current;
    // Prefer next slide first (for NextSlideCard), then outward by distance.
    let best: number | null = null;
    let bestScore = Infinity;
    for (const s of placements.keys()) {
      if (completedPosters.has(s)) continue;
      const score = s === cur + 1 ? 0 : Math.abs(s - cur) + (s < cur ? 0.5 : 0);
      if (score < bestScore) {
        bestScore = score;
        best = s;
      }
    }
    return best;
  };

  const pumpPosters = (gen: number) => {
    if (posterRunning || gen !== posterGen) return;
    const s = nextPosterSlide();
    if (s === null) return;
    const list = placements.get(s);
    if (!list) return;
    const hasHtml = list.some(isHtml);
    // Heavy HTML posters wait for a longer idle window (unless it's the
    // immediate next slide shown in NextSlideCard) so offscreen iframe
    // snapshots never stall rapid navigation or scrubbing.
    const idleNeeded = hasHtml ? (s === presio.slide.current + 1 ? 800 : 2500) : 500;
    const wait = lastActivityAt + idleNeeded - performance.now();
    if (wait > 0) {
      setTimeout(() => pumpPosters(gen), Math.ceil(wait));
      return;
    }
    posterRunning = true;
    void Promise.all(list.map(async (p) => ({ p, image: await poster(p) })))
      .then((posters) => {
        if (gen !== posterGen) return;
        completedPosters.add(s);
        presio.layers.set(
          s,
          posters.flatMap(({ p, image }) => (image ? [{ x: p.x, y: p.y, w: p.w, h: p.h, image, fit: "cover" as const }] : []))
        );
      })
      .finally(() => {
        posterRunning = false;
        if (gen === posterGen) setTimeout(() => pumpPosters(gen), hasHtml ? 250 : 80);
      });
  };

  const load = async () => {
    let next: Placements;
    try {
      next = await readPlacements();
    } catch {
      return;
    }
    release(placements);
    placements = next;
    reportKeyframes();
    posterGen++;
    completedPosters.clear();
    lastActivityAt = performance.now();
    presio.layers.clear();
    const gen = posterGen;
    setTimeout(() => pumpPosters(gen), 800);
    // Opening (or reloading) the deck counts as arriving at its slide, unless
    // the session already holds a command for it.
    if (!loaded && state?.slide !== presio.slide.current) enterSlide();
    loaded = true;
  };

  let lastSlideChange = -Infinity;
  let enterTimer: ReturnType<typeof setTimeout> | undefined;
  presio.slide.onChange(() => {
    const now = performance.now();
    const flipping = now - lastSlideChange < 150;
    lastSlideChange = now;
    lastActivityAt = now;
    clearTimeout(enterTimer);
    if (!loaded) return;
    if (flipping) enterTimer = setTimeout(enterSlide, 150);
    else enterSlide();
  });
  presio.deck.onChange(load);
  void load();

  // The item a shortcut acts on: the one last used on this slide, else the first.
  const target = (candidates: Placement[]): Placement | undefined =>
    (state?.slide === presio.slide.current && candidates.find((p) => p.id === state!.id)) || candidates[0];

  const isPlaying = (p: Placement) => {
    const slide = presio.slide.current;
    if (lastTime && lastTime.slide === slide && lastTime.id === p.id && Date.now() - lastTime.at < SAMPLE_FRESH_MS) {
      return lastTime.playing;
    }
    return state?.slide === slide && state.id === p.id && state.action === "play";
  };

  presio.commands.register("togglePlay", () => {
    const p = target(onSlide().filter(isPlayable));
    if (p) state = sendState(presio.slide.current, p.id, isPlaying(p) ? "pause" : "play", state);
  });

  presio.commands.register("restart", () => {
    const p = target(onSlide());
    if (p) state = sendState(presio.slide.current, p.id, "reset", state);
  });

  // pdf-lib only loads when a download asks for it.
  presio.deck.onExport(async (bytes) => (await import("./bake")).bakeMedia(bytes, placements));
}
