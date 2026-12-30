// What accounts this server has, from the <meta> tags it puts on every page
// (server/app.ts). None on a server set up without them, which is the default for
// self-hosting: then the login UI is hidden, and what would need an account to
// attach to (sharing, drawing, notes) works with the controller token alone.

function meta(name: string): string | undefined {
  return document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content;
}

const offers = meta("presio-accounts")?.split(" ") ?? [];

/** Dev only: VITE_DEV_USER starts signed in as a made-up user (lib/auth.tsx). */
export const devUserEmail: string | undefined = import.meta.env.DEV ? import.meta.env.VITE_DEV_USER : undefined;

/** Whether there are accounts at all. */
export const authEnabled = offers.includes("on") || !!devUserEmail;
export const githubEnabled = offers.includes("github");
/** Whether people can sign up and reset passwords, which takes email. */
export const signUpEnabled = offers.includes("signup");
/** Cloudflare Turnstile's public key, where the server checks for bots. */
export const turnstileSiteKey = meta("presio-turnstile");
