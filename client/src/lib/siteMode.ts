// What the server says about itself in <meta> tags on every page (server/app.ts).

function meta(name: string): string | undefined {
  return document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content;
}

/** A public test version (a pull request preview), which the home page says it is. */
export const testSite = meta("presio-test-site") === "true";
