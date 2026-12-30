// Plugin histories in a live session (presio.history; the store is
// historyStore.ts): catching up, and the controller's commits, seeds, snapshots
// and resets.

import { asRecord, PLUGIN_ID_RE } from "../validation.js";
import { HistoryError, parseBase, sanitizeHead, sanitizeHistoryCommit, SHA256_RE } from "./historyStore.js";
import type { Events, Room } from "./room.js";

const isPluginId = (v: unknown): v is string => typeof v === "string" && PLUGIN_ID_RE.test(v);

export function historyEvents(room: Room): Events {
  const { history } = room;
  const { sessionId } = room.host;

  return {
    // Anyone may catch up: a device sends the head it has and gets what it's
    // missing. Viewers only do on joining or after a gap.
    history_sync: async (conn, data, reply) => {
      const r = asRecord(data);
      const head = sanitizeHead(r.head);
      if (!isPluginId(r.plugin) || !head) return reply({ error: "Bad request" });
      if (conn.data.role !== "controller" && !room.allow(conn, "audience")) return reply({ error: "Too many requests" });
      reply(await history.sync(sessionId, r.plugin, head));
    },

    // The controller's edits: ordered here, then sent to everyone, the sender
    // included — that's how it learns the entry's place.
    history_commit: room.controllerOnly(async (_conn, data, reply) => {
      const commit = sanitizeHistoryCommit(data);
      if (!commit) return reply({ error: "Bad commit" });
      try {
        const entry = await history.commit(sessionId, commit);
        if (entry) room.broadcast("history_entry", { plugin: commit.plugin, entry });
        reply({ ok: true });
      } catch (err) {
        if (!(err instanceof HistoryError)) throw err;
        reply({ error: err.message });
      }
    }),

    // A deck shared with edits already on it: the controller's copy becomes the
    // session's, from a seed blob it uploaded first.
    history_seed: room.controllerOnly(async (conn, data, reply) => {
      const { plugin, sha } = asRecord(data);
      if (!isPluginId(plugin) || typeof sha !== "string" || !SHA256_RE.test(sha)) return reply({ error: "Bad seed" });
      const seeded = await history.seed(sessionId, plugin, sha);
      if (seeded) room.broadcast("history_reset", { plugin }, { except: conn });
      reply({ ok: seeded });
    }),

    // The controller took a snapshot: the log may start from it.
    history_snapshot: room.controllerOnly(async (_conn, data, reply) => {
      const r = asRecord(data);
      const base = parseBase(r.base);
      if (!isPluginId(r.plugin) || !base?.snapshot) return reply({ ok: false });
      reply({ ok: await history.snapshot(sessionId, r.plugin, { seq: base.seq, hash: base.hash, sha: base.snapshot }) });
    }),

    // A different deck: start the plugin's history afresh, everywhere.
    history_reset: room.controllerOnly(async (conn, data) => {
      const { plugin } = asRecord(data);
      if (!isPluginId(plugin)) return;
      await history.reset(sessionId, plugin);
      room.broadcast("history_reset", { plugin }, { except: conn });
    }),
  };
}
