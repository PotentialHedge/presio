// Builds and deploys a Preview: `npm run preview -- <name>` (pr-123). Prints its
// address last. Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.
//
// Previews hang off a Worker of their own, never the real one, and share its
// database, so migrations from different branches meet there. If they clash,
// delete its tables: nothing in it matters.

import { execFileSync } from "node:child_process";
import path from "node:path";

const cwd = path.join(import.meta.dirname, "..");
const name = process.argv[2];
if (!name) throw new Error("usage: npm run preview -- <name>");
const version = `${name}-${execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd, encoding: "utf8" }).trim()}`;

const wrangler = (...args: string[]) => execFileSync("npx", ["wrangler", ...args], { cwd, stdio: ["ignore", "pipe", "inherit"], encoding: "utf8" });

execFileSync("node", ["scripts/assets.ts"], { cwd, stdio: "inherit", env: { ...process.env, APP_VERSION: version } });
console.log(wrangler("d1", "migrations", "apply", "presio", "--remote", "--preview"));
const out = wrangler("preview", "--worker-name", "presio-preview", "--name", name, "--var", `APP_VERSION:${version}`, "--message", version, "--json");
console.log(out);
console.log((JSON.parse(out) as { preview: { urls: string[] } }).preview.urls[0]);
