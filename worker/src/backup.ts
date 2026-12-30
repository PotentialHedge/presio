// A daily copy of what can't be made again, accounts and newsletter sign-ups, in a
// bucket of its own that keeps every copy for a month whatever happens (infra/). D1
// itself can go back to any minute of the last 30 days; this is for when the
// database is gone. Shared decks aren't copied: they last days, and ending a
// presentation promises that its file is gone.

import { env } from "cloudflare:workers";
import { d1 } from "./storage.js";

/** In the order they have to be restored in. Logins themselves aren't kept. */
const TABLES = ["auth_users", "auth_accounts", "newsletter_signups"];
const PAGE = 500;

const literal = (value: unknown): string =>
  value === null || value === undefined ? "NULL" : typeof value === "number" ? String(value) : `'${String(value).replaceAll("'", "''")}'`;

/** Writes the copy: SQL that adds what is missing, for `wrangler d1 execute`. */
export async function backUp(): Promise<void> {
  const lines: string[] = [];
  const counts: string[] = [];
  for (const table of TABLES) {
    let rows = 0;
    for (;;) {
      const page = await d1.all(`SELECT * FROM ${table} ORDER BY rowid LIMIT ${PAGE} OFFSET ${rows}`, []);
      for (const row of page) {
        lines.push(`INSERT OR IGNORE INTO ${table} (${Object.keys(row).join(", ")}) VALUES (${Object.values(row).map(literal).join(", ")});`);
      }
      rows += page.length;
      if (page.length < PAGE) break;
    }
    counts.push(`${rows} ${table}`);
  }
  const key = `${new Date().toISOString().slice(0, 10)}.sql`;
  await env.BACKUPS.put(key, new TextEncoder().encode(`-- ${counts.join(", ")}\n${lines.join("\n")}\n`), { httpMetadata: { contentType: "application/sql" } });
  console.log(`Backed up ${counts.join(", ")}`);
}
