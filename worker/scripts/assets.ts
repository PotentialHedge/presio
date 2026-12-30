// Builds the client and puts together the files uploaded with the Worker
// (worker/dist): the client, plus the JSON schemas the server keeps elsewhere.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = path.join(import.meta.dirname, "../..");
const out = path.join(root, "worker/dist");

execFileSync("npm", ["run", "build"], {
  cwd: path.join(root, "client"),
  stdio: "inherit",
  // No accounts yet, whatever client/.env says: empty hides the login UI.
  env: { ...process.env, VITE_SUPABASE_URL: "", VITE_SUPABASE_PUBLISHABLE_DEFAULT_KEY: "" },
});

fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(path.join(root, "client/dist"), out, { recursive: true });
fs.cpSync(path.join(root, "schema"), path.join(out, "schema"), { recursive: true });
