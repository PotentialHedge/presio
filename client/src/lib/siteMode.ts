// What the server says about itself in <meta> tags on every page (server/app.ts).

function meta(name: string): string | undefined {
  return document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content;
}

/** A public test version (next.presio.xyz), which the home page says it is. */
export const testSite = meta("presio-test-site") === "true";

/** Whether this server can share decks at all. Without it only decks kept in
 *  this browser work, and the share surfaces say so instead of offering it. */
export const sharingAvailable = meta("presio-sharing") !== "off";
