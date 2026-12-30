import type { Live } from "../live/types.js";

/** Records what live sessions would be told, in place of having any. */
export function fakeLive() {
  const emissions: { room: string; event: string; payload: unknown }[] = [];
  const live: Live = {
    deckUpdated: async (room, payload) => void emissions.push({ room, event: "deck_updated", payload }),
    deckMoved: async (room, pdfUrl) => void emissions.push({ room, event: "deck_moved", payload: { pdfUrl } }),
    end: async (room) => void emissions.push({ room, event: "session_ended", payload: undefined }),
    putBlob: async () => ({ ok: true }),
    getBlob: async () => null,
  };
  return { live, emissions };
}
