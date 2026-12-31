---
title: Make a presentation with Presio
description: For AI agents — write a talk from scratch with speaker notes and live HTML animations, and open it in Presio.
canonical: BASE/create.md
last_updated: 2026-12-31
---

# Make a presentation

Your user asked for a presentation "with Presio" and has no PDF yet. You write the slides in Typst, compile them to a PDF, and open that in Presio. The PDF is a normal one that opens anywhere; in Presio its speaker notes show up beside the slides and its HTML animations are live.

If they already have a PDF, skip to [Open it](#4-open-it).

## 1. Agree on the talk

You need a topic, and roughly who it's for and how long it is. If the topic is missing, ask for all three in one message. If you have the topic, start, and say what you assumed. Count on about one slide a minute.

## 2. Set up

`typst --version` must say 0.15 or newer. If it's missing or older, ask before installing: `brew install typst`, `winget install --id Typst.Typst`, or `cargo install --locked typst-cli`.

**No shell?** Write `deck.typ` (and any `.html` files) for the user, who can compile them at https://typst.app and drop the PDF on BASE.

**They prefer LaTeX?** Use Beamer with `presio.sty` from https://github.com/PotentialHedge/presio-latex-package: `\presionote{…}` and `\presiomedia{…}`. It can't embed HTML yet.

## 3. Write it

A folder with `deck.typ` and one folder per animation. This compiles as it is:

```typst
#import "@preview/presio:0.4.0": media, speaker-notes

#set page(width: 32cm, height: 18cm, margin: 2cm)
#set text(size: 26pt)
#show heading.where(level: 1): it => {
  pagebreak(weak: true)
  text(size: 1.4em, it.body)
  v(0.6em)
}

#align(horizon)[
  #text(size: 2.2em, weight: "bold")[Why the sky is blue]

  A five-minute talk
]
#speaker-notes[Ask the room to guess first.]

= Blue light scatters more

#align(center, media(
  path("scatter/index.html"),
  placeholder: image("scatter/still.svg", width: 100%),
  width: 80%,
  aspect-ratio: 5 / 2,
))

#speaker-notes[
  Drag the slider towards blue and watch the path bend.
]
```

- `= Heading` starts a slide. Put `#speaker-notes[…]` on every slide: what to say, not what the slide already says. For bold or lists, pass a markdown string instead: `#speaker-notes("Say **this** first.\n\n- one\n- two")`.
- The page is 32 × 18 cm. A slide that overflows silently becomes two, and its notes land on the second: the PDF must have exactly as many pages as you planned, which the checker can't tell you. Keep headings to about 30 characters so they stay on one line.
- One idea per slide, few words, 24pt or larger. Set a font the user has (`typst fonts`) and one accent colour. Prefer a picture, a chart or an animation to a list.
- `media` also takes GIFs, MP4/WebM (with a `placeholder:` image) and YouTube or Vimeo links.

### Animations

Give the talk at least one where movement explains something. It is an ordinary web page:

- Keep it in one `index.html` with its CSS and JavaScript inline. Other files it loads must be listed in `assets: (path("scatter/main.js"),)`.
- Drive it with `requestAnimationFrame` and the time passed to it, or with CSS animations: Presio plays, pauses and seeks them. White background, `width: 100%; height: 100%`, no scrolling. If it repeats, let the page loop by itself: with `duration:` set, every loop starts the page afresh and undoes what the presenter changed.
- Let the presenter play with it: sliders, buttons and dragging all work. Keep them out of the bottom fifth, where Presio shows its playback bar. Form fields reach the audience by themselves; for anything else call `presio.sync({ get: () => state, set: (s) => { state = s } })` inside `if (window.presio)`.
- `placeholder:` is what everyone else sees in a normal PDF viewer, so make it a real still of the animation: an SVG you write, or a screenshot. Give it `width: 100%` and the same proportions as `aspect-ratio:`, or it won't line up with the animation.
- All options (`sync`, `keyframes`, `poster-at`, …): https://github.com/PotentialHedge/presio-typst-package#readme

## 4. Open it

```bash
typst compile deck.typ deck.pdf
typst compile deck.typ 'preview-{0p}.png' --ppi 60      # look at every slide, fix what overflows
curl -s -F file=@deck.pdf BASE/api/check                # notes and media are valid
curl -s -F file=@deck.pdf BASE/api/present              # returns "url"
```

Open the returned `url` in the user's browser (`open`, `xdg-open` or `start`), or give it to them. It works once: the browser keeps the PDF and the server's copy is deleted. To try the deck in a browser of your own first, upload it separately for that.

This sends the PDF to BASE for that moment. If the talk is confidential, skip both `curl` calls and have the user drop `deck.pdf` on BASE instead, where it never leaves their browser.

## 5. Tell them how to use it

In a few lines: where the files are, that **Open Viewer** gives the window for the projector, that Share lets others follow on their own devices, and that you can change any slide.

To update the talk, compile again and repeat the present call with `session_id` (the `id` you got) and `controller_token` (the `t=` in the `url`): BASE/llms-full.txt.
