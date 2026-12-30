// Sending a deck to the server (server/lib/receiveDeck.ts): ask for an upload where
// it will be used, stream the bytes there, then name the upload in the request that
// uses it.

import { jsonBody } from "@/lib/request";

/**
 * Uploads `pdf` and hands it over with a JSON request to `use`. `offer` is where
 * that deck's uploads are asked for, which is refused right away if the deck
 * wouldn't be welcome. Returns the answer; throws a RequestError when refused.
 */
export async function sendDeck(
  to: { offer: string; use: string },
  pdf: Blob,
  details: { total_slides: number; [field: string]: unknown },
  options: { headers?: Record<string, string>; offerBody?: object; failed: string }
): Promise<Record<string, unknown>> {
  const post = async (path: string, body: object) => {
    const res = await fetch(path, {
      method: "POST",
      headers: { ...options.headers, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return jsonBody(res, options.failed);
  };
  const { upload } = await post(to.offer, options.offerBody ?? {});
  const sent = await fetch(`/api/uploads/${upload}`, { method: "PUT", headers: { "Content-Type": "application/pdf" }, body: pdf });
  await jsonBody(sent, options.failed);
  return post(to.use, { ...details, upload });
}
