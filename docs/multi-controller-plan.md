# Multiple controllers: Phase 1 plan

Issue: [#115](https://github.com/PotentialHedge/presio/issues/115). Status: draft, revised after two
reviews, not implemented. Problems described here were found by reading the code, not reproduced.

## Goal

Several devices control one shared deck at once. Nobody is demoted, and nobody needs to know which
device does what behind the scenes.

In scope: full co-controllers of a **shared** deck, all holding today's controller token.
Out of scope: limited controllers ([#190](https://github.com/PotentialHedge/presio/issues/190)) and
several controller windows of a **local** deck (unchanged).

### What people should experience

| Situation | Result |
|---|---|
| Laptop plus own phone, or a co-presenter | Both control the deck. Plugins and sound stay on the laptop |
| Second tab, late joiner | Joins in; nothing moves or restarts |
| Both press Next at about the same moment | One slide forward, not two |
| Presenter reloads, or loses Wi-Fi, during a video | It plays on from where it was |
| Laptop goes to sleep | Others keep full control; Next always works |
| One person zooms, the other changes slide | The new slide shows unzoomed |
| One edits notes while the other presents | Neither the text nor the other's notes are lost |
| Server restarts | Plugins, drawings and on-screen state are still there |

## Two pull requests

**PR 1, groundwork.** Sections 1 to 3. No visible multi-controller behaviour, still one controller.
It fixes problems that exist today and can ship and settle by itself.

**PR 2, several controllers.** Sections 4 to 7.

---

# PR 1: groundwork

## 1. Live state survives a restart

Published plugins, their settings, retained messages and blank live only in server memory, so a
restart empties viewers' plugins until the presenter returns. The server will save them beside the
history log, which already survives restarts, and load them before answering a join. Writes are
debounced like the log's, and flushed on SIGTERM; a crash can lose about the last second.

- The existing client re-seed stays only for a session with no saved state (the first deploy).
- Audience slots keep today's re-seed from the presenter's page.
- The current slide is also held in memory and read when `session_state` is sent. Today a join can
  read the row before a pending write lands and send viewers back a slide.
- `session_state` gains `blanked`.

## 2. Deck revisions

Two integers on `sessions`: `deck_rev` goes up on every stored change, `replaced_rev` records the
`deck_rev` of the last real replacement. Both are written inside one per-session lock shared by
`/pdf`, `/api/present`, MCP updates and `deck-refreshed`, which re-reads the row once it holds it.

- **Viewers** reload only when `replaced_rev` moves. Notes saves stay silent for them, as today.
- `GET /api/sessions/:id`, `session_state` and `deck_updated` carry both. Stored decks load with
  `?v=<deck_rev>`, so a cached copy can't be mistaken for the current one. Swaps are keyed by
  revision, and a load older than the newest announced one is discarded.
- **Page count**: a replacement updates the count for every socket in the room. The server ignores
  `total_slides_change` for decks it stores, since it counts those pages itself, and the client
  effect that sends it doesn't run during a swap: today it sends the *old* count.
- **Current slide**: a notes save never writes `current_slide`. Today it writes back the value it
  read before the upload. Replacements clamp the live value.

### Drawings

- The server alone resets shared histories, when a replacement, accepted refresh or URL-backed
  deck's new page count changes the number of pages. It ignores `history_reset` from clients.
- Each history has a generation, raised by a reset and carried in syncs, entries, seeds and commits.
  The server refuses other generations, so a stroke drawn on the old deck can't land on the new one
  and an old copy can't be seeded back. A client told of a new generation drops its copy and pending ops.
- `HistoryStore.seed` checks again after awaiting the blob. A refused seed syncs again at once.

### Notes

- A revision belongs to a loaded document. `deck.bytes()` returns it, and `deck.save(bytes, { base })`
  passes it back. Third-party plugins that omit it keep working, unprotected.
- A stale save gets 409 with `edited` or `replaced`. On `edited`, the notes plugin re-reads,
  re-applies its slide and retries once. On `replaced`, it stops and keeps the text on screen.
- A changed draft survives slide changes: the panel shows the current slide's notes with an
  "Unsaved draft for slide 5" chip that returns to it. An unchanged one just follows the slide.

## 3. Video keeps its place

Today a reloaded presenter starts a playing video from 0:00, and viewers follow.

- The retained media command also carries a position: `{ slide, id, action, seq, t, at }`, with `at`
  in server time. The driving player updates it on play, pause, seek, restart, each keyframe stop,
  and every 10 s while playing. A player that starts later begins at `t` plus the time since `at`,
  respecting loop, end and the next keyframe.
- `deck.onChange("edit")` leaves players alone when the media placements haven't changed, so saving
  notes no longer restarts a video.

---

# PR 2: several controllers

## 4. Controllers and the lead

Every controller can change slides, blank, sync, zoom, draw, use the join code and media controls,
edit notes, replace the deck and end the session. One of them is internally the **lead**, for jobs
that need one owner: publishing plugins, media timing and autoplay, sound for "presenter only",
history snapshots, URL-deck polling, and receiving audience input. It is not a permission.

**Identity.** `join_session` carries `device` (the existing `presio_device_id`), `tab`, and whether
the device signed in with a passphrase. `tab` is taken out of sessionStorage on load and put back on
`pagehide`, so a reload keeps it and "Duplicate tab" doesn't copy it.

**The lead stays put.** The saved state records the session's **owner**: the first device to lead,
replaced only when a passphrase device led first and a non-passphrase one joins.

1. The same tab rejoining replaces its old socket and keeps the lead.
2. If the lead goes, another tab on the owner's device takes over, else the longest-connected controller.
3. When the owner returns and a substitute leads, the owner gets the lead back.
4. Nobody else ever takes it from a working lead.

**Noticing a dead lead.** While there is more than one controller, the server pings the lead every
5 s and moves the lead after two missed answers, instead of waiting for the socket to time out. A
lead that wakes up answers again and rule 3 applies.

**Owner away.** Viewers keep the owner's plugins. The substitute drives the built-in ones, and may
add built-ins that a new deck needs. For the rest it shows: "Poll is running from another device
that's offline", with **Use this device's plugins**. That makes this device the owner and publishes
its own set, which also takes a stuck poll off viewers' screens.

**Joining.**

- After the database await, stop if the socket has already disconnected; otherwise it would register
  after its own cleanup ran.
- Membership is also removed when a socket rejoins as a viewer or in another session.
- A client without `device` or `tab` (an old one) never matches another, and leads only when alone.
- Everything that skips "the controller" today (`presence.in`, `plugin_presence`, `audience_set`)
  skips every controller. Messages addressed to one viewer can't target a controller.
- `controllers_state { count, lead }` counts tabs, so a reconnect doesn't show an extra person.
- Controllers get a light refresh every 30 s that returns only `session_state`. Repeating the full
  join would re-send settings and tell poll plugins their data was reset.
- `controller_replaced` is no longer sent. `leadOnly` silently ignores an old client's
  `plugins_publish`, so differing plugin sets can't loop.

## 5. Slides, blank and zoom

- **Next / Previous**: a press within 400 ms of *someone else's* move in the same direction is
  ignored. A person's own quick presses always count.
- **Blank**: the client sends the wanted state, so two people pressing it together agree.
- **Zoom**: owned by the tab that zoomed in. Scale 1 from anyone else is ignored, which also stops
  the endless loop today's zoom effect would cause between two controllers. Changing slide clears
  the shared zoom and the owner's own view. It is also cleared when the owner leaves.

## 6. Plugins on several controllers

A co-controller runs its own plugins without a viewer side (notes, timer, private ones) and the
built-ins the lead published. Messages of plugins without a viewer side no longer leave the device.
Third-party plugins that viewers see run on the lead only: they are written for one presenter, and
other devices never approved them. A small notice says they run on another device.

Settings are per device and viewers follow the lead's. Drawing's `hidden` also travels as a retained
message, because it is meant for the audience. "Lead" stays internal, not part of the plugin API.

**Retained messages converge.** The server relays them with `retain` and always acks the sender,
refusals included, on the same socket and so in order. A controller with an unacked change to a key
ignores others' values for it until the ack. On rejoining it takes the server's state, removals
included, except for its unacked keys, which it sends again *after* the join. Socket.IO would
otherwise flush them before it, and the server would drop them.

**Media.** A co-controller gets a viewer-style player that follows the lead, with its own play,
pause, restart and audio buttons, and stays silent. It must not use the presenter's player, which
reports every pause as a command: a phone locking its screen could pause everyone. A co-controller
promoted to lead keeps its player's position.

**Keyframe steps.** When the lead has announced a step, a co-controller's Next asks the lead to take
it. With no answer in 500 ms the slide changes normally, so Next never does nothing.

**Drawing.** Controllers see each other's live strokes and laser. There is one draft per sender,
dropped when that sender leaves. **Join code**: every controller's button shows the same state.

## 7. UI and docs

- Header: "2 controllers" when there is more than one.
- Share dialog and `ControllerLinkField`: several people can control at once.
- End and Replace confirmations say when others are presenting. Ending shows other controllers the
  "ended" notice and stops them reconnecting, instead of sending them Home.
- "Presenter only" sound names the device it plays on.
- `plugins.md`: `deck.save` with `base`, and where third-party plugins run.

---

## Rollout

- SQLite gets a migration. An older build refuses the upgraded database, so rolling back means
  restoring the automatic backup.
- Postgres gets `alter table ... add column if not exists` in `dbschema.sql`. The bundled Compose
  setup applies it before the app starts. Anyone applying it by hand must do so before deploying:
  `join_session` hides the query error, so a missing column would read as "Session not found" for
  everyone. Log that error, and put the step in the release notes.
- Confirm on staging that the API sees the new columns without a restart.

## Checks

PR 1:

- Restart: viewers keep plugins and retained state, with the presenter away for over a minute.
- Replace 10 slides with 20, then go to slide 15 at once. Replace while a client is offline.
- Draw on the old deck after the reset; bring back an old saved copy.
- Change slide during a slow notes save: nobody is moved back, and no viewer downloads the PDF.
- Two notes saves crossing, including a re-read between another save's read and write.
- Reload the presenter two minutes into a video, and save notes during one: the position holds.

PR 2, with two controllers and a viewer in separate browser contexts:

- A phone opened from the account list, and through the link, while the laptop runs a poll.
- Second tab, duplicated tab, reload, owner leaving and returning, and a disconnect during join.
- A suspended lead on a keyframe slide: Next still works, and another device takes over.
- Next pressed together and 200 ms apart; zoom then a slide change by the other person.
- Simultaneous drawing, a drop mid-stroke, retained changes made at the same time and while offline.
- Autoplay fires once. A co-controller's screen locking pauses nobody.
- Differing plugin sets, and an old client alongside a new one.

By hand before release: a laptop and a real phone, through a full talk with video, a restart, sleep
and a Wi-Fi drop. Browser tests can't reproduce phone suspension faithfully.

## Known limits

- Scrubbing a video, and third-party plugins that viewers see, work from the lead only.
- After a lead vanishes, audience input and autoplay wait up to about 10 s for the next one.
- Every controller can end the session or replace the deck, and one device's access can't be
  revoked separately (#190).
