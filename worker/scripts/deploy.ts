// Builds and deploys the Worker, named after the commit it was built from
// (what /healthz reports). Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.

import { execFileSync } from "node:child_process";
import path from "node:path";

const cwd = path.join(import.meta.dirname, "..");
const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const version = `next-${git("rev-parse", "--short", "HEAD")}${git("status", "--porcelain") ? "-dirty" : ""}`;

execFileSync("node", ["scripts/assets.ts"], { cwd, stdio: "inherit", env: { ...process.env, APP_VERSION: version } });
// Before the code, so a migration must work with the version still running.
execFileSync("npx", ["wrangler", "d1", "migrations", "apply", "presio", "--remote"], { cwd, stdio: "inherit" });
execFileSync("npx", ["wrangler", "deploy", "--var", `APP_VERSION:${version}`, "--message", version], { cwd, stdio: "inherit" });
