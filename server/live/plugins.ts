// Plugins in a live session: which run on viewers, their settings, their
// messages (and what's retained for late joiners), and which viewer runs what.

import {
  jsonSize,
  MAX_PLUGINS_PER_SESSION,
  MAX_RETAINED_BYTES_PER_PLUGIN,
  MAX_RETAINED_PER_PLUGIN,
  sanitizePluginEvent,
  sanitizePluginLoadFailure,
  sanitizePluginPresence,
  sanitizePluginSettings,
  sanitizePublishedPlugin,
  type PublishedPlugin,
  type Retain,
} from "../validation.js";
import type { Events, Room } from "./room.js";
import type { Conn } from "./types.js";

// A presenter plugin message kept for viewers who join later (the plugin's
// current "state of the world": which poll is open, whether the join code is
// up, what's drawn on each slide).
interface RetainedEvent {
  plugin: string;
  type: string;
  payload: unknown;
  /** true for the session, "deck" until the deck is replaced. */
  retain: Exclude<Retain, false>;
  /** The payload's size as JSON, for the per-plugin budget. */
  size: number;
}

export interface PluginRoom {
  events: Events;
  /** What a joining window needs to mount the session's plugins: which run and
   *  where each loads from (viewers fetch them themselves), the presenter's
   *  settings for each, and the retained messages. */
  state(): unknown;
  /** Which viewers run which plugins. */
  running(): { plugin: string; viewer: string }[];
  /** `conn` runs these now; the controller hears what changed. */
  setRunning(conn: Conn, plugins: string[]): void;
  published(id: string): PublishedPlugin | undefined;
  /** The deck was replaced: forget what was retained for the old one (drawings,
   *  keyed by slide number). The presenter's page does the same. */
  forgetDeck(): void;
  restore(): void;
}

export function pluginEvents(room: Room): PluginRoom {
  const { store } = room.host;
  let published = new Map<string, PublishedPlugin>();
  const settings = new Map<string, Record<string, unknown>>();
  const retained = new Map<string, RetainedEvent>();

  const forget = (key: string) => {
    if (retained.delete(key)) store.delete(`retained:${key}`);
  };

  // Keep (or, for a null payload, forget) a presenter's message, within its
  // plugin's budget. Over budget it's still relayed live, just not kept.
  const keep = (event: RetainedEvent) => {
    const key = `${event.plugin}\u0000${event.type}`;
    if (event.payload === null) return forget(key);
    const plugins = new Set<string>();
    let count = 0;
    let bytes = 0;
    for (const [k, e] of retained) {
      plugins.add(e.plugin);
      if (e.plugin !== event.plugin || k === key) continue;
      count++;
      bytes += e.size;
    }
    if (!plugins.has(event.plugin) && plugins.size >= MAX_PLUGINS_PER_SESSION) return;
    if (count >= MAX_RETAINED_PER_PLUGIN || bytes + event.size > MAX_RETAINED_BYTES_PER_PLUGIN) return;
    retained.set(key, event);
    store.put(`retained:${key}`, event);
  };

  const self: PluginRoom = {
    state: () => ({
      plugins: [...published.values()],
      settings: Object.fromEntries(settings),
      retained: [...retained.values()].map(({ plugin, type, payload, retain }) => ({ plugin, type, payload, retain })),
    }),

    running() {
      const viewers: { plugin: string; viewer: string }[] = [];
      for (const conn of room.host.conns().values()) {
        if (conn.data.role === "controller") continue;
        for (const plugin of conn.data.plugins ?? []) viewers.push({ plugin, viewer: conn.id });
      }
      return viewers;
    },

    setRunning(conn, next) {
      const before = conn.data.plugins ?? [];
      conn.data.plugins = next;
      conn.save();
      const { controller } = room;
      if (!controller || controller === conn) return;
      const tell = (plugin: string, here: boolean) => room.send(controller, "plugin_viewer", { plugin, viewer: conn.id, here });
      for (const plugin of before) if (!next.includes(plugin)) tell(plugin, false);
      for (const plugin of next) if (!before.includes(plugin)) tell(plugin, true);
    },

    published: (id) => published.get(id),

    forgetDeck() {
      for (const [key, event] of retained) if (event.retain === "deck") forget(key);
    },

    restore() {
      for (const [, list] of store.list("published")) published = new Map((list as PublishedPlugin[]).map((p) => [p.id, p]));
      for (const [key, value] of store.list("settings:")) settings.set(key.slice("settings:".length), value as Record<string, unknown>);
      for (const [key, value] of store.list("retained:")) retained.set(key.slice("retained:".length), value as RetainedEvent);
    },

    events: {
      // The controller publishes the plugins that have to run on viewers — where
      // each loads from and its hash, never the plugin itself — replacing whatever
      // it published before.
      plugins_publish: room.controllerOnly((_conn, data) => {
        const { plugins } = (data ?? {}) as { plugins?: unknown };
        if (!Array.isArray(plugins)) return;
        published = new Map();
        for (const raw of plugins.slice(0, MAX_PLUGINS_PER_SESSION)) {
          const plugin = sanitizePublishedPlugin(raw);
          if (plugin) published.set(plugin.id, plugin);
        }
        store.put("published", [...published.values()]);
        room.broadcast("plugins_state", self.state());
      }),

      // The presenter changed a plugin's settings: keep them for joiners and pass
      // them on to the plugin's viewer instances.
      plugin_settings: room.controllerOnly((conn, data) => {
        const update = sanitizePluginSettings(data);
        if (!update) return;
        if (!settings.has(update.plugin) && settings.size >= MAX_PLUGINS_PER_SESSION) return;
        settings.set(update.plugin, update.settings);
        store.put(`settings:${update.plugin}`, update.settings);
        room.broadcast("plugin_settings", update, { except: conn });
      }),

      // The presenter's messages go to everyone else (and are kept for late joiners
      // when retained); the audience's go to the presenter only, so one phone can't
      // broadcast to the whole room.
      plugin_event: (conn, data) => {
        const event = sanitizePluginEvent(data);
        if (!event) return;
        const { plugin, type, payload, volatile } = event;

        if (conn.data.role === "controller") {
          const message = { plugin, type, payload, from: "presenter" };
          if (event.to) {
            const viewer = room.host.conns().get(event.to);
            if (viewer?.data.role === "viewer") room.send(viewer, "plugin_event", message, { volatile });
            return;
          }
          if (event.retain) keep({ plugin, type, payload, retain: event.retain, size: jsonSize(payload) });
          room.broadcast("plugin_event", message, { volatile, except: conn, gather: true });
          return;
        }

        const { controller } = room;
        // Audience: only to a plugin the presenter actually published.
        if (!controller || !published.has(plugin) || !room.allow(conn, "audience")) return;
        room.send(controller, "plugin_event", { plugin, type, payload, from: "audience", sender: conn.id });
      },

      // A viewer's plugins with frames running now (the whole set, re-sent on every
      // join). Not checked against what's published: after a restart, viewers say
      // what they run before the presenter has republished.
      plugin_presence: (conn, data) => {
        if (conn.data.role !== "viewer") return;
        const plugins = sanitizePluginPresence(data);
        if (plugins && room.allow(conn, "audience")) self.setRunning(conn, plugins);
      },

      // A viewer couldn't load one of the published plugins (a presenter's localhost
      // dev server, a version that changed under its URL): tell the presenter, who
      // otherwise can't see it.
      plugin_load_failed: (conn, data) => {
        if (conn.data.role !== "viewer") return;
        const failure = sanitizePluginLoadFailure(data);
        if (!failure || published.get(failure.plugin)?.hash !== failure.hash || !room.allow(conn, "audience")) return;
        const { controller } = room;
        if (controller) room.send(controller, "plugin_load_failed", { ...failure, sender: conn.id });
      },
    },
  };
  return self;
}
