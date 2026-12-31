// The live media on the slide, on the presenter's current slide and on every
// viewer. The presenter's copy carries the controls, drawn on each item, and
// is the one every screen follows. Viewers show no controls, except on an
// HTML animation the presenter lets them run themselves.
//
// The slides either side are built ahead, hidden, so an animation or video
// is already showing its first frame when its slide comes up rather than
// the PDF's placeholder while it loads.
//
// With no presenter (a handout link: presio.session.solo), the device viewing
// it drives its own media the way the presenter's does.
//
// Keyframes (a video's or an animation's): the presenter's next / previous
// step through them before moving on to another slide. Next plays on to the
// next keyframe and stops there (pressed while it plays, it skips straight
// there); after the last, it plays out, and the next press is the next slide.
// Previous goes back to the keyframe before, paused.

import { createPlayer, type Player } from "./players";
import { isEmbed, isHtml, isPlayable, isVideo, readPlacements, release, type Placement, type Placements } from "./placements";
import { poster } from "./posters";
import {
  DEFAULT_AUDIO,
  mutedHere,
  parseAudio,
  parseModes,
  parseState,
  parseTime,
  parsePageStates,
  type PageStates,
  sendState,
  type AudioState,
  type AudioTarget,
  type MediaState,
  type Modes,
} from "./protocol";
import { icon } from "./icons";

interface Item {
  p: Placement;
  el: HTMLElement;
  player: Player;
  poster: HTMLImageElement | null;
  controls: HTMLElement | null;
  /** The last command applied, by seq. */
  applied: number;
  /** Played on past its last keyframe: next is the next slide now. */
  done: boolean;
  /** The keyframes last seen, to notice a page declaring its own. */
  seen: string;
  layer: Layer;
}

/** One slide's items, in a box of their own: shown, or built ahead and hidden. */
interface Layer {
  slide: number;
  el: HTMLElement;
  items: Item[];
}

// How close (s) counts as at a keyframe; and how far past one previous
// still goes back to it rather than to the one before.
const AT = 0.05;
const BACK = 0.3;

/** Built ahead, hidden: what loads with no visible flash to speak of. A GIF
 *  animates by itself (it would be part-way through when shown), and an
 *  embed is someone else's player. */
const preloadable = (p: Placement) => isHtml(p) || isVideo(p);

/** Slide changes closer together than this (ms) are flipping through. */
const FLIP_MS = 150;

const AUDIO_CHOICES: { label: string; muted: boolean; target?: AudioTarget }[] = [
  { label: "Muted", muted: true },
  { label: "Presenter only", muted: false, target: "presenter" },
  { label: "Viewers only", muted: false, target: "viewers" },
  { label: "Presenter and viewers", muted: false, target: "both" },
];

// Keys an HTML animation hands back, and the deck command each one runs.
const NAV_COMMANDS: Record<string, string> = {
  ArrowRight: "presio.nextSlide",
  ArrowDown: "presio.nextSlide",
  PageDown: "presio.nextSlide",
  ArrowLeft: "presio.prevSlide",
  ArrowUp: "presio.prevSlide",
  PageUp: "presio.prevSlide",
};

export function runSlide() {
  // Who drives the media here: the presenter, or — with no presenter at all
  // (a handout, presio.session.solo) — this device, for itself: the players'
  // own controls, autoplay, and next / previous through keyframes. A solo
  // device is alone like a local deck, so there's no one to route audio to
  // or hand an animation to.
  const presenter = presio.role === "presenter" || !!presio.session.solo;
  const root = document.getElementById("root")!;
  let placements: Placements = new Map();
  let slide = presio.slide.current;
  // The shown slide's items, and the slides either side, built ahead.
  let layer: Layer | null = null;
  let items: Item[] = [];
  const ahead = new Map<number, Layer>();
  let state: MediaState | null = null;
  let audio: AudioState = DEFAULT_AUDIO;
  let modes: Modes = {};
  // The page states of the slide's HTML animations: the presenter's own, or
  // (viewers) the presenter's latest.
  let pages: PageStates | null = null;
  let pagesTooBig = false;
  // The audio menu, open under this item's controls.
  let menuFor: string | null = null;

  /** An HTML animation viewers run themselves, not following the presenter. */
  const independent = (p: Placement) => isHtml(p) && (modes[p.id] ?? p.sync === "independent");

  /** On the slide showing now (not built ahead, not gone). */
  const shown = (item: Item) => item.layer === layer && items.includes(item);

  // --- Players ---

  const createItem = (p: Placement, into: Layer): Item => {
    const el = document.createElement("div");
    el.className = "item";
    Object.assign(el.style, { left: `${p.x * 100}%`, top: `${p.y * 100}%`, width: `${p.w * 100}%`, height: `${p.h * 100}%` });
    const item: Item = { p, el, player: null!, poster: null, controls: null, applied: 0, done: false, seen: "", layer: into };
    // What a player reports counts once its slide shows.
    item.player = createPlayer(p, presenter, {
      sample: presenter
        ? (t, playing) => {
            if (!shown(item)) return;
            const until = item.player.holdAt ?? undefined;
            presio.messages.send("time", { slide: p.slide, id: p.id, t, playing, sampledAt: presio.clock.now(), until });
          }
        : undefined,
      changed: () => update(item),
      // The video's own controls: what they do is the presenter's command.
      acted: presenter ? (action) => shown(item) && act(p, action) : undefined,
      // The presenter's "Sync": every viewer running it themselves jumps
      // to this moment (and carries on from there on their own).
      syncViewers: presenter
        ? (t, playing, page) => {
            if (shown(item)) presio.messages.send("jump", { slide: p.slide, id: p.id, t, playing, sampledAt: presio.clock.now(), state: page });
          }
        : undefined,
      // What the presenter changed on an animation: viewers following it
      // take it on, and later ones start from it.
      state: presenter ? (page) => shown(item) && sharePage(p, page) : undefined,
      mutedHere: presenter ? (muted) => shown(item) && setAudio(nativeMute(muted)) : undefined,
      key: (key) => {
        const command = NAV_COMMANDS[key];
        if (command && shown(item)) void presio.commands.execute(command).catch(() => {});
      },
    });
    item.player.setIndependent?.(independent(p));
    item.player.setMuted(true);
    // A spinner until the player has something to show (shown after a
    // moment, so a quick load doesn't flash it).
    const spinner = document.createElement("div");
    spinner.className = "loading";
    spinner.setAttribute("role", "progressbar");
    spinner.setAttribute("aria-label", "Loading");
    el.append(spinner);
    // The poster shows until the player has something to show. An
    // animation's poster takes about as long as the animation itself, so
    // it gets the PDF's placeholder and the spinner instead.
    if (!isHtml(p)) void poster(p).then((url) => {
      if (!url || item.player.ready || !live(item)) return;
      const img = document.createElement("img");
      img.className = "poster";
      img.alt = "";
      img.src = url;
      item.poster = img;
      el.prepend(img);
    });
    el.append(item.player.element);
    return item;
  };

  /** A slide's items in a box of their own; built ahead, only what loads
   *  unseen, hidden until shown. */
  const createLayer = (n: number, hidden: boolean): Layer => {
    const el = document.createElement("div");
    el.className = hidden ? "slide ahead" : "slide";
    const l: Layer = { slide: n, el, items: [] };
    l.items = (placements.get(n) ?? []).filter((p) => !hidden || preloadable(p)).map((p) => createItem(p, l));
    for (const item of l.items) el.append(item.el);
    root.append(el);
    return l;
  };

  const destroyLayer = (l: Layer) => {
    for (const item of l.items) item.player.destroy();
    l.items = [];
    l.el.remove();
  };

  /** Still around: shown, or built ahead. */
  const live = (item: Item) => item.layer.items.includes(item) && (item.layer === layer || ahead.get(item.layer.slide) === item.layer);

  // Deferred teardown + ahead-building so revealing a pre-built slide never
  // stalls the frame with base64/srcdoc construction or iframe destruction.
  let aheadRaf = 0;
  let aheadTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingDestroy: Layer[] = [];
  const flushDeferred = () => {
    cancelAnimationFrame(aheadRaf);
    clearTimeout(aheadTimer);
    aheadRaf = 0;
    aheadTimer = undefined;
    const toDestroy = pendingDestroy;
    pendingDestroy = [];
    for (const l of toDestroy) destroyLayer(l);
  };
  const scheduleAhead = () => {
    cancelAnimationFrame(aheadRaf);
    clearTimeout(aheadTimer);
    aheadRaf = requestAnimationFrame(() => {
      aheadRaf = 0;
      aheadTimer = setTimeout(() => {
        aheadTimer = undefined;
        const toDestroy = pendingDestroy;
        pendingDestroy = [];
        for (const l of toDestroy) destroyLayer(l);
        buildAhead();
      }, 0);
    });
  };

  /** Show the current slide: the one built ahead when there is one, with
   *  whatever wasn't built ahead added in its place. */
  const build = (skipAhead = false) => {
    if (layer) {
      // Release focus if an element inside the outgoing slide (e.g. a <video>
      // or animation iframe) held it, so a demoted .ahead layer never traps keys.
      if (document.activeElement instanceof HTMLElement && layer.el.contains(document.activeElement)) {
        document.activeElement.blur();
        (window.frameElement as HTMLElement | null)?.blur();
      }
      // Silence and pause immediately. If the outgoing slide is adjacent to
      // the new one and consists solely of preloadable items (HTML animations /
      // videos), demote it straight into `ahead` so we don't destroy it and
      // immediately rebuild it from scratch 16ms later.
      for (const item of layer.items) {
        item.player.setMuted(true);
        item.player.command("pause", -1);
        item.applied = 0;
        item.done = false;
      }
      if (
        Math.abs(layer.slide - slide) === 1 &&
        layer.items.length > 0 &&
        layer.items.every((i) => preloadable(i.p)) &&
        !ahead.has(layer.slide)
      ) {
        layer.el.classList.add("ahead");
        ahead.set(layer.slide, layer);
        // Pre-seek hidden videos back to frame 0 in the background so stepping
        // back to this slide starts instantaneously without a seek stall.
        const demoted = layer;
        setTimeout(() => {
          if (ahead.get(demoted.slide) !== demoted) return;
          for (const item of demoted.items) {
            if (isVideo(item.p) && (item.player.time?.() ?? 0) > 0.05) item.player.seek?.(0);
          }
        }, 64);
      } else {
        layer.el.remove();
        pendingDestroy.push(layer);
      }
    }
    menuFor = null;
    const built = ahead.get(slide);
    ahead.delete(slide);
    if (built) {
      layer = built;
      const list = placements.get(slide) ?? [];
      const have = new Map(built.items.map((i) => [i.p, i]));
      let after: HTMLElement | null = null;
      const all: Item[] = [];
      for (let i = list.length - 1; i >= 0; i--) {
        let item = have.get(list[i]);
        if (!item) {
          item = createItem(list[i], built);
          built.el.insertBefore(item.el, after);
        }
        after = item.el;
        all.unshift(item);
      }
      built.items = all;
      built.el.classList.remove("ahead");
    } else {
      layer = createLayer(slide, false);
    }
    items = layer.items;
    if (presenter) pages = { slide, states: {} };
    for (const item of items) {
      item.player.setIndependent?.(independent(item.p));
      if (!presenter && pages?.slide === slide && item.p.id in pages.states) item.player.setState?.(pages.states[item.p.id]);
    }
    applyState(true);
    applyAudio(true);
    for (const item of items) update(item);
    if (!skipAhead) scheduleAhead();
    claimSteps();
  };

  /** Take the shown slide's media away, building nothing in its place (yet). */
  const clearShown = () => {
    cancelAnimationFrame(aheadRaf);
    clearTimeout(aheadTimer);
    if (layer) {
      for (const item of layer.items) {
        item.player.setMuted(true);
        item.player.command("pause", -1);
      }
      layer.el.remove();
      pendingDestroy.push(layer);
    }
    layer = null;
    items = [];
    menuFor = null;
    claimSteps();
  };

  /** The slides either side, built hidden one per idle turn so background
   *  video/animation loading never stalls incoming next/prev commands;
   *  anything else built ahead goes. */
  const buildAhead = () => {
    const want = [slide + 1, slide - 1].filter((n) => (placements.get(n) ?? []).some(preloadable));
    for (const [n, l] of ahead) {
      if (want.includes(n)) continue;
      destroyLayer(l);
      ahead.delete(n);
    }
    const missing = want.find((n) => !ahead.has(n));
    if (missing === undefined) return;
    ahead.set(missing, createLayer(missing, true));
    // Yield a turn before building the next adjacent slide so user input
    // always preempts background preloading.
    if (want.some((n) => !ahead.has(n))) {
      aheadTimer = setTimeout(() => {
        aheadTimer = undefined;
        buildAhead();
      }, 32);
    }
  };

  const dropAhead = () => {
    flushDeferred();
    for (const l of ahead.values()) destroyLayer(l);
    ahead.clear();
  };

  /** Act on the presenter's latest command, once per command. Every
   *  autoplay item starts by itself when its slide comes up, on every screen
   *  (two autoplay videos side by side both play; a handout has no
   *  presenter to start anything), unless a command for it came first. A
   *  viewer running an animation themselves takes no commands for it. */
  const applyState = (quiet = false) => {
    const current = state?.slide === slide ? state : null;
    for (const item of items) {
      const own = !presenter && independent(item.p);
      const forItem = !own && current && current.id === item.p.id ? current : null;
      if (!forItem) {
        if (item.p.autoplay && item.applied === 0) {
          item.applied = -1;
          item.player.autostart();
          if (keyframesOf(item).length) item.player.hold?.(keyframesOf(item)[0]);
        }
      } else if (forItem.seq !== item.applied) {
        item.applied = forItem.seq;
        item.player.command(forItem.action, forItem.seq);
        // The presenter's plays stop at the next keyframe (viewers hear of
        // it with the time); a restart starts the keyframes over.
        if (presenter && keyframesOf(item).length) {
          if (forItem.action === "reset") item.done = false;
          if (forItem.action !== "pause") item.player.hold?.(item.done ? null : nextKeyframe(item));
        }
      }
    }
    if (!quiet) for (const item of items) update(item);
  };

  const applyAudio = (quiet = false) => {
    const muted = mutedHere(audio);
    for (const item of items) item.player.setMuted(muted);
    if (!quiet) for (const item of items) update(item);
  };

  // --- Presenter controls, on each item ---

  const act = (p: Placement, action: MediaState["action"]) => {
    state = sendState(slide, p.id, action, state);
    applyState();
  };

  // Unmuting here means hearing it here: a deck routed to viewers only plays
  // on both.
  const nativeMute = (muted: boolean): AudioState => {
    if (muted) return { ...audio, muted: true };
    if (presio.session.local) return { muted: false, target: "presenter" };
    return { muted: false, target: audio.target === "viewers" ? "both" : audio.target };
  };

  const setIndependent = (p: Placement, value: boolean) => {
    modes = { ...modes, [p.id]: value };
    presio.messages.send("modes", modes, { retain: true });
    applyModes();
  };

  const sharePage = (p: Placement, page: unknown) => {
    if (pages?.slide !== p.slide) return;
    pages.states[p.id] = page;
    // A message has to fit the relay's limit (16 KB).
    const big = JSON.stringify(pages).length > 15_000;
    if (big && !pagesTooBig) console.warn("[media] An animation's state is too big to share with viewers (over 15 KB).");
    pagesTooBig = big;
    if (!big) presio.messages.send("page", pages, { retain: true });
  };

  const applyModes = () => {
    for (const item of items) item.player.setIndependent?.(independent(item.p));
    applyState();
  };

  const setAudio = (next: AudioState) => {
    audio = next;
    presio.messages.send("audio", audio, { retain: true });
    menuFor = null;
    applyAudio();
  };

  const button = (name: string, title: string, onClick: () => void, className = "") => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = className;
    b.title = title;
    b.setAttribute("aria-label", title);
    b.dataset.testid = `media-${name}`;
    b.innerHTML = icon(name);
    b.onclick = (e) => {
      e.stopPropagation();
      onClick();
    };
    return b;
  };

  const renderControls = (item: Item) => {
    const { p, player } = item;
    const bar = document.createElement("div");
    bar.className = "controls";
    // A local deck's viewer window is on this machine: audio plays here
    // only, so there's nothing to route.
    const local = presio.session.local;
    const openMenu = () => {
      menuFor = menuFor === p.id ? null : p.id;
      for (const i of items) update(i);
    };
    if (isHtml(p)) {
      // The animation's own controls (in its frame) play, pause, restart and
      // seek; here is who drives it on viewers' screens. A local deck's
      // viewer window is this machine's, so there's no one else to hand it to.
      if (!local) {
        const own = independent(p);
        bar.append(
          button(
            own ? "users" : "follow",
            own ? "Viewers control it themselves — click to have them follow you" : "Viewers follow you — click to let them control it",
            () => setIndependent(p, !own),
            own ? "on" : ""
          )
        );
      }
    } else if (isVideo(p)) {
      // A video plays, seeks and mutes from its own controls; all that's left
      // here is where a synced deck's audio plays.
      if (!local) {
        const heard = !audio.muted;
        bar.append(button(heard ? "sound" : "muted", "Play audio on…", openMenu, heard ? "on" : ""));
      }
    } else {
      if (isEmbed(p)) {
        const playing = player.playing;
        bar.append(
          button(playing ? "pause" : "play", playing ? "Pause" : "Play", () => act(p, playing ? "pause" : "play"), playing ? "on" : "")
        );
      }
      bar.append(button("restart", "Restart from the beginning", () => act(p, "reset")));
      if (isEmbed(p)) {
        const muted = audio.muted;
        bar.append(
          button(
            muted ? "muted" : "sound",
            muted ? "Unmute" : "Mute",
            () => setAudio({ muted: !muted, target: local ? "presenter" : audio.target }),
            muted ? "" : "on"
          )
        );
        if (!local) bar.append(button("chevron", "Play audio on…", openMenu, "narrow"));
      }
    }
    if (menuFor === p.id) {
      const menu = document.createElement("div");
      menu.className = "menu";
      menu.setAttribute("role", "menu");
      const heading = document.createElement("div");
      heading.className = "heading";
      heading.textContent = "Play audio on";
      menu.append(heading);
      for (const choice of AUDIO_CHOICES) {
        const selected = choice.muted ? audio.muted : !audio.muted && audio.target === choice.target;
        const option = button(selected ? "check" : "blank", choice.label, () =>
          setAudio({ muted: choice.muted, target: choice.target ?? audio.target })
        );
        option.dataset.testid = `media-audio-${choice.muted ? "muted" : choice.target}`;
        option.setAttribute("role", "menuitemradio");
        option.setAttribute("aria-checked", String(selected));
        option.insertAdjacentText("beforeend", choice.label);
        menu.append(option);
      }
      bar.append(menu);
    }
    item.controls?.remove();
    item.controls = bar.childElementCount ? bar : null;
    if (item.controls) item.el.append(bar);
    // Open upward when there's no room below.
    const menu = bar.querySelector<HTMLElement>(".menu");
    if (menu && menu.getBoundingClientRect().bottom > window.innerHeight) menu.classList.add("up");
  };

  // --- Redraw one item, and what of the page this frame takes input on ---

  // Waiting to say a slide is drawn (presio.slide.setCovers): until then
  // Presio masks the PDF's placeholder and keeps this frame out of sight, so
  // a slide reached before its media has loaded shows neither the
  // placeholder nor a poster that isn't the media's first frame.
  let drawnWaiters: (() => boolean)[] = [];
  const settleDrawn = () => {
    drawnWaiters = drawnWaiters.filter((check) => !check());
  };
  /** Settles once slide `s` shows its media (or the deck has moved on).
   *  Returns undefined synchronously when already ready so the runtime can
   *  signal slide.shown in the same frame with zero cover-mask flash. */
  const drawn = (s: number): Promise<void> | void => {
    if (slide !== s || (layer?.slide === s && items.every((i) => i.player.ready))) return;
    return new Promise<void>((resolve) => {
      const check = () => {
        const done = slide !== s || (layer?.slide === s && items.every((i) => i.player.ready));
        if (done) resolve();
        return done;
      };
      if (!check()) drawnWaiters.push(check);
    });
  };

  const update = (item: Item) => {
    if (!live(item)) return;
    item.el.classList.toggle("ready", item.player.ready);
    if (drawnWaiters.length) settleDrawn();
    if (item.player.ready) item.el.querySelector(":scope > .loading")?.remove();
    if (item.player.ready && item.poster) {
      item.poster.remove();
      item.poster = null;
    }
    // A page's own keyframes arrive once it loads, after it may have been
    // told to play: it stops at the next one all the same.
    const seen = keyframesOf(item).join();
    if (seen !== item.seen) {
      item.seen = seen;
      learnKeyframes(item);
      if (seen && !item.done && item.player.holdAt == null) item.player.hold?.(nextKeyframe(item));
    }
    if (!shown(item)) return;
    if (presenter) renderControls(item);
    scheduleInteractive();
    claimSteps();
  };

  // --- Keyframes: the presenter's next / previous ---

  /** Its keyframes: the deck's, else the ones an HTML page declares itself. */
  const keyframesOf = (item: Item): number[] =>
    item.p.keyframes.length ? item.p.keyframes : (item.player.keyframes ?? []);

  // How many keyframes pages declared for themselves, by slide: learned here as
  // a slide is built (ahead, too), sooner than the background, which counts
  // the rest (background.ts), finds out.
  const learned = new Map<number, number>();
  const learnKeyframes = (item: Item) => {
    if (!presenter || !presio.supports("stepCounts") || item.p.keyframes.length) return;
    const first = item.layer.items.find((i) => keyframesOf(i).length);
    if (first !== item) return;
    learned.set(item.layer.slide, keyframesOf(item).length);
    presio.slide.setStepCounts([...learned].map(([slide, count]) => ({ slide, count })));
  };
  const forgetKeyframes = () => {
    if (!learned.size) return;
    learned.clear();
    presio.slide.setStepCounts([]);
  };

  /** The first keyframe still ahead of it. */
  const nextKeyframe = (item: Item): number | null => {
    const t = item.player.time?.() ?? 0;
    return keyframesOf(item).find((k) => k > t + AT) ?? null;
  };

  /** The item next / previous step: the one last used, else the first with keyframes. */
  const stepItem = (): Item | undefined => {
    const keyed = items.filter((i) => keyframesOf(i).length && i.player.ready && i.player.time);
    return (state?.slide === slide && keyed.find((i) => i.p.id === state!.id)) || keyed[0];
  };

  /** What next does on it, or null when next is the next slide. */
  const nextStep = (item: Item): (() => void) | null => {
    const { p, player } = item;
    if (item.done) return null;
    const t = player.time!();
    const k = nextKeyframe(item);
    if (k !== null) {
      // Playing: skip there. Paused: play there.
      if (player.playing) {
        return () => {
          player.hold?.(null);
          act(p, "pause");
          player.seek?.(k);
        };
      }
      return () => act(p, "play");
    }
    // Stopped at the last keyframe, before the end: play the rest.
    const at = keyframesOf(item).some((k) => Math.abs(k - t) <= AT);
    const length = player.duration?.() ?? null;
    if (!player.playing && at && (length === null || t < length - AT)) {
      return () => {
        item.done = true;
        act(p, "play");
      };
    }
    return null;
  };

  /** What previous does on it: back to the keyframe (or start) before. */
  const prevStep = (item: Item): (() => void) | null => {
    const { p, player } = item;
    const t = player.time!();
    const to = [0, ...keyframesOf(item)].filter((k) => k < t - BACK).pop();
    if (to === undefined) return null;
    return () => {
      item.done = false;
      player.hold?.(null);
      act(p, "pause");
      player.seek?.(to);
    };
  };

  /** How many of its keyframes it has reached, for the controller to show. */
  const progress = (item: Item): { index: number; count: number } => {
    const times = keyframesOf(item);
    const t = item.player.time!();
    return { index: item.done ? times.length : times.filter((k) => k <= t + AT).length, count: times.length };
  };

  // Claimed while there's a step to take, so the deck's next / previous
  // come here; checked as the media plays.
  const claimSteps = () => {
    if (!presenter || !presio.supports("steps")) return;
    const item = stepItem();
    presio.slide.setSteps(item ? { next: !!nextStep(item), prev: !!prevStep(item), ...progress(item) } : {});
  };
  if (presenter) window.setInterval(claimSteps, 200);

  if (presenter && presio.supports("steps")) {
    presio.slide.onStep((direction) => {
      const item = stepItem();
      const step = item && (direction === "next" ? nextStep(item) : prevStep(item));
      if (step) {
        step();
        claimSteps();
        return;
      }
      // Claimed a moment ago, nothing to step to now: the slide moves.
      presio.slide.setSteps(item ? progress(item) : {});
      void presio.commands.execute(direction === "next" ? "presio.nextSlide" : "presio.prevSlide").catch(() => {});
    });
  }

  let interactiveKey = "";
  let interactiveQueued = false;
  const scheduleInteractive = () => {
    if (interactiveQueued) return;
    interactiveQueued = true;
    requestAnimationFrame(() => {
      interactiveQueued = false;
      const width = window.innerWidth;
      const height = window.innerHeight;
      if (!width || !height) return;
      // The presenter's controls, and the videos', embeds' and animations'
      // own controls; a viewer's "tap to enable audio", and an animation
      // they run themselves.
      const targets = presenter
        ? items.flatMap((i) => [
            ...(isPlayable(i.p) ? [i.el] : []),
            ...(i.controls ? [...i.controls.children] : []),
          ])
        : [
            ...root.querySelectorAll(".tap-audio"),
            ...items.filter((i) => independent(i.p) && (i.p.controls || i.p.interactive)).map((i) => i.el),
          ];
      const regions = targets.map((el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left / width, y: r.top / height, w: r.width / width, h: r.height / height };
      }).filter((r) => r.w > 0 && r.h > 0);
      const key = JSON.stringify(regions);
      if (key === interactiveKey) return;
      interactiveKey = key;
      presio.ui.setInteractive(regions.length ? regions : false);
    });
  };
  window.addEventListener("resize", scheduleInteractive);

  // --- Inputs ---

  presio.messages.onMessage(({ type, payload }) => {
    if (type === "state") {
      state = parseState(payload) ?? state;
      applyState();
    } else if (type === "audio") {
      audio = parseAudio(payload) ?? audio;
      applyAudio();
    } else if (type === "modes") {
      modes = parseModes(payload) ?? modes;
      applyModes();
      for (const item of items) update(item);
    } else if (type === "jump" && !presenter) {
      const time = parseTime(payload);
      const item = time?.slide === slide ? items.find((i) => i.p.id === time.id) : undefined;
      if (time && item && independent(item.p)) item.player.jump?.(time, (payload as { state?: unknown }).state ?? null);
    } else if (type === "page" && !presenter) {
      pages = parsePageStates(payload) ?? pages;
      if (pages?.slide === slide) {
        for (const item of items) if (item.p.id in pages.states) item.player.setState?.(pages.states[item.p.id]);
      }
    } else if (type === "time" && !presenter) {
      const time = parseTime(payload);
      const item = time?.slide === slide ? items.find((i) => i.p.id === time.id) : undefined;
      if (time && item && !independent(item.p)) item.player.follow(time);
    }
  });

  // Flipping through slides (a held arrow key): a slide passed in a moment
  // never gets far enough to show its media, so what it is shown on waits
  // for the deck to stop — what was on screen goes at once all the same.
  let lastChange = -Infinity;
  let settle: ReturnType<typeof setTimeout> | undefined;
  presio.slide.onChange(({ current }) => {
    if (current === slide) return;
    slide = current;
    const now = performance.now();
    const flipping = now - lastChange < FLIP_MS;
    lastChange = now;
    clearTimeout(settle);
    if (flipping && !ahead.has(slide)) {
      clearShown();
      settle = setTimeout(() => build(), FLIP_MS);
    } else if (flipping) {
      build(true);
      settle = setTimeout(scheduleAhead, FLIP_MS);
    } else {
      build();
    }
    settleDrawn();
  });

  const load = async () => {
    let next: Placements;
    try {
      next = await readPlacements();
    } catch {
      return;
    }
    const prev = placements;
    placements = next;
    // Where media goes, a new page's placeholder stays masked until the
    // media is drawn, so it never shows on its own first.
    if (presio.supports("covers")) {
      presio.slide.setCovers(
        [...placements.values()].flat().map(({ slide: s, x, y, w, h }) => ({ slide: s, x, y, w, h })),
        drawn,
      );
    }
    dropAhead();
    clearTimeout(settle);
    forgetKeyframes();
    build();
    release(prev);
  };
  presio.deck.onChange(load);
  void load();
}
