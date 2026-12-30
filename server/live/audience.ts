// presio.audience in a live session: each viewer's input, one slot per viewer
// under each key a plugin opened. Viewers write their own slot; the presenter
// opens, closes and clears keys, and hears about writes in batches with a summary
// computed here, so a big room stays cheap. The presenter's page mirrors the slots
// and re-seeds them where they were lost.
//
// Viewers identify themselves with an anonymous id their browser keeps for the
// session, so a reconnect keeps its slot. It's for slotting only: nothing here
// trusts it beyond "this is the slot to write".

import {
  AUDIENCE_KEY_RE,
  AudienceSlots,
  ChangeBatcher,
  VIEWER_ID_RE,
  type AudienceJoin,
  type AudienceKeyState,
} from "../../shared/plugin/audience.js";
import { asRecord, PLUGIN_ID_RE } from "../validation.js";
import type { PluginRoom } from "./plugins.js";
import type { Events, Room } from "./room.js";

export interface AudienceRoom {
  events: Events;
  restore(): void;
  /** Drop what still waits to reach the presenter. */
  stop(): void;
}

const SEP = "\u0000";
const NOT_PUBLISHED = 'That plugin isn\'t published to viewers with the "audience" permission';
const BAD_KEY = "A key is 1–64 letters, digits or _ . : -";

export function audienceEvents(room: Room, plugins: PluginRoom): AudienceRoom {
  const { store } = room.host;
  const slots = new Map<string, AudienceSlots>();
  /** A seed added slots since the last pull: viewers re-join to get them back. */
  let seeded = false;

  const slotsOf = (plugin: string): AudienceSlots => {
    let s = slots.get(plugin);
    if (!s) slots.set(plugin, (s = new AudienceSlots()));
    return s;
  };

  // Kept one value at a time: a key's together can be megabytes.
  const saveKey = (plugin: string, key: string) => store.put(`key:${plugin}${SEP}${key}`, slotsOf(plugin).isOpen(key));
  const saveSlot = (plugin: string, key: string, viewer: string, value: unknown) => {
    const at = `slot:${plugin}${SEP}${key}${SEP}${viewer}`;
    if (value === null) store.delete(at);
    else store.put(at, value);
  };

  const batcher = new ChangeBatcher((batch, changes) => {
    const [plugin, key] = batch.split(SEP);
    const { controller } = room;
    // No controller: it pulls everything when it re-joins.
    if (controller) room.send(controller, "audience_update", { plugin, key, summary: slotsOf(plugin).summary(key), changes });
  });

  // Only a plugin the presenter published, and that asks for the "audience"
  // permission in the manifest it published, has slots.
  const audiencePlugin = (id: unknown): string | null => {
    if (typeof id !== "string" || !PLUGIN_ID_RE.test(id)) return null;
    return plugins.published(id)?.manifest.permissions.includes("audience") ? id : null;
  };

  /** The key a request is about, or null after saying what's wrong. */
  const keyOf = (data: unknown, reply: (d: unknown) => void): { plugin: string; key: string } | null => {
    const r = asRecord(data);
    const plugin = audiencePlugin(r.plugin);
    if (!plugin) reply({ error: NOT_PUBLISHED });
    else if (typeof r.key !== "string" || !AUDIENCE_KEY_RE.test(r.key)) reply({ error: BAD_KEY });
    else return { plugin, key: r.key };
    return null;
  };

  const setOpen = (open: boolean) =>
    room.controllerOnly((conn, data, reply) => {
      const at = keyOf(data, reply);
      if (!at) return;
      if (slotsOf(at.plugin).setOpen(at.key, open)) {
        saveKey(at.plugin, at.key);
        room.broadcast("audience_state", { ...at, open }, { except: conn });
      }
      reply({ ok: true });
    });

  return {
    restore() {
      for (const [at, open] of store.list("key:")) {
        const [plugin, key] = at.slice("key:".length).split(SEP);
        slotsOf(plugin).setOpen(key, open === true);
      }
      for (const [at, value] of store.list("slot:")) {
        const [plugin, key, viewer] = at.slice("slot:".length).split(SEP);
        slotsOf(plugin).put(key, viewer, value);
      }
    },

    stop: () => batcher.drop(""),

    events: {
      // A viewer (re)joining: remember its id, and give back each audience plugin's
      // key states and its own values.
      audience_join: (conn, data, reply) => {
        const { viewer } = asRecord(data);
        if (typeof viewer !== "string" || !VIEWER_ID_RE.test(viewer)) return reply({ error: "Bad request" });
        if (!room.allow(conn, "audience")) return reply({ error: "Too many requests" });
        conn.data.viewerId = viewer;
        conn.save();
        const joined: AudienceJoin = {};
        for (const [plugin, s] of slots) {
          if (audiencePlugin(plugin)) joined[plugin] = { keys: s.keyStates(), mine: s.mine(viewer) };
        }
        reply({ plugins: joined });
      },

      // A viewer's write to its own slot (null removes it).
      audience_set: (conn, data, reply) => {
        const { viewerId, role } = conn.data;
        if (role === "controller") return reply({ error: "The presenter has no slot of their own" });
        if (!viewerId) return reply({ error: "Not joined to the audience yet" });
        const at = keyOf(data, reply);
        if (!at) return;
        if (!room.allow(conn, "audience")) return reply({ error: "Too many answers at once: try again in a moment" });
        const value = asRecord(data).value ?? null;
        const error = slotsOf(at.plugin).write(at.key, viewerId, value);
        if (error) return reply({ error });
        saveSlot(at.plugin, at.key, viewerId, value);
        batcher.add(`${at.plugin}${SEP}${at.key}`, viewerId, value);
        reply({ ok: true });
      },

      audience_open: setOpen(true),
      audience_close: setOpen(false),

      audience_clear: room.controllerOnly((conn, data, reply) => {
        const at = keyOf(data, reply);
        if (!at) return;
        for (const viewer of Object.keys(slotsOf(at.plugin).all(at.key))) saveSlot(at.plugin, at.key, viewer, null);
        slotsOf(at.plugin).clear(at.key);
        room.broadcast("audience_cleared", at, { except: conn });
        reply({ ok: true });
      }),

      // The presenter's mirror, on (re)joining: keys the room lacks come in whole, and
      // values it has no slot for are added; what it has wins. Sent in parts when big,
      // so only the slots are merged.
      audience_seed: room.controllerOnly((_conn, data, reply) => {
        const r = asRecord(data);
        const plugin = audiencePlugin(r.plugin);
        if (!plugin) return reply({ error: NOT_PUBLISHED });
        const s = slotsOf(plugin);
        for (const [key, state] of Object.entries(asRecord(r.keys))) {
          if (!AUDIENCE_KEY_RE.test(key) || typeof state !== "object" || state === null) continue;
          if (!s.merge(key, state as AudienceKeyState)) continue;
          seeded = true;
          saveKey(plugin, key);
          for (const [viewer, value] of Object.entries(s.all(key))) saveSlot(plugin, key, viewer, value);
        }
        reply({ ok: true });
      }),

      // Everything held for a plugin, for the presenter's mirror to adopt. It ends a
      // re-seed: viewers re-join, to get back what it restored.
      audience_pull: room.controllerOnly((conn, data, reply) => {
        const plugin = audiencePlugin(asRecord(data).plugin);
        if (!plugin) return reply({ error: NOT_PUBLISHED });
        if (seeded) room.broadcast("audience_resync", undefined, { except: conn });
        seeded = false;
        reply({ keys: slotsOf(plugin).toJSON() });
      }),
    },
  };
}
