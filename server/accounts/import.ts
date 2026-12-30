// Brings the accounts and newsletter sign-ups of a Presio 3 with Supabase over:
//
//   npm run import-accounts -- <postgres url>                  into this server's SQLite
//   npm run import-accounts -- <postgres url> --d1 <database>  into a D1 database, by its id,
//                             with CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN set
//
// Only reads the old database, and writes nothing anywhere else: what it carries
// includes password hashes. People keep their id, their password or GitHub login,
// and whether they confirmed their address, unless the old server did that
// for them (ENABLE_EMAIL_AUTOCONFIRM). Can be run again: what is there already
// is left as it is.

import "dotenv/config";
import pg from "pg";
import { openLocalDb } from "../local/db.js";
import type { SqlDriver } from "../local/queryBuilder.js";

interface OldUser {
  id: string;
  email: string | null;
  password: string | null;
  confirmed: boolean;
  /** Confirmed by the server on signing up, with no mail sent: nobody proved it. */
  autoconfirmed: boolean;
  gone: "deleted" | "banned" | null;
  created_at: Date;
}
interface OldIdentity {
  user_id: string;
  provider: string;
  provider_id: string;
  created_at: Date;
}

/** D1 over Cloudflare's HTTP API. */
function remoteD1(database: string): SqlDriver {
  const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token } = process.env;
  if (!account || !token) throw new Error("--d1 needs CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN");
  const query = async (sql: string, params: unknown[]) => {
    const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/d1/database/${database}/query`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ sql, params }),
    });
    const body = (await res.json()) as {
      success: boolean;
      errors: { message: string }[];
      result: { results: Record<string, unknown>[]; meta: { changes: number } }[];
    };
    if (!body.success) throw new Error(body.errors.map((e) => e.message).join("; "));
    return body.result[0];
  };
  return {
    all: async (sql, params) => (await query(sql, params)).results,
    run: async (sql, params) => (await query(sql, params)).meta.changes,
  };
}

const [source, flag, database] = process.argv.slice(2);
if (!source?.startsWith("postgres") || (flag && (flag !== "--d1" || !database))) {
  console.error("usage: npm run import-accounts -- <postgres url> [--d1 <database id>]");
  process.exit(1);
}
const target = flag ? remoteD1(database) : openLocalDb().driver;

const old = new pg.Client({ connectionString: source });
await old.connect();
await old.query("BEGIN READ ONLY");
const { rows: users } = await old.query<OldUser>(`
  SELECT id, lower(email) AS email, nullif(encrypted_password, '') AS password,
         email_confirmed_at IS NOT NULL AS confirmed,
         confirmation_sent_at IS NULL AND email_confirmed_at - created_at < interval '2 seconds'
           AND NOT EXISTS (SELECT 1 FROM auth.identities i WHERE i.user_id = u.id AND i.provider <> 'email') AS autoconfirmed,
         CASE WHEN deleted_at IS NOT NULL THEN 'deleted' WHEN banned_until > now() THEN 'banned' END AS gone,
         created_at
  FROM auth.users u ORDER BY created_at`);
const { rows: identities } = await old.query<OldIdentity>(
  "SELECT user_id, provider, provider_id, created_at FROM auth.identities WHERE provider <> 'email'"
);
const { rows: signups } = await old.query<{ email: string; created_at: Date }>("SELECT email, created_at FROM newsletter_signups");
await old.end();

const counts = { users: 0, passwords: 0, github: 0, signups: 0, already: 0 };
const problems: string[] = [];
const now = new Date().toISOString();

const addLogin = (id: string, provider: string, account: string, user: string, password: string | null, created: Date) =>
  target.run(
    `INSERT INTO auth_accounts (id, providerId, accountId, userId, password, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
    [id, provider, account, user, password, created.toISOString(), now]
  );

for (const user of users) {
  const logins = identities.filter((i) => i.user_id === user.id);
  if (user.gone || !user.email) {
    problems.push(`${user.id}: left out, ${user.gone ?? "no email address"}`);
    continue;
  }
  const [taken] = await target.all("SELECT id FROM auth_users WHERE email = ? AND id <> ?", [user.email, user.id]);
  if (taken) {
    problems.push(`${user.id}: left out, its address has another account here (${taken.id})`);
    continue;
  }
  const added = await target.run(
    `INSERT INTO auth_users (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, '', ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
    [user.id, user.email, user.confirmed && !user.autoconfirmed ? 1 : 0, user.created_at.toISOString(), now]
  );
  // Whoever is here already may have changed how they log in since. Without any
  // way to, it is a run that stopped halfway: carry on with it.
  const [login] = added ? [] : await target.all("SELECT id FROM auth_accounts WHERE userId = ? LIMIT 1", [user.id]);
  if (login) {
    counts.already++;
    continue;
  }
  counts.users++;
  if (user.autoconfirmed) problems.push(`${user.id}: must confirm its address, which nobody ever proved`);
  let ways = 0;
  if (user.password?.startsWith("$2")) {
    await addLogin(`password-${user.id}`, "credential", user.id, user.id, user.password, user.created_at);
    counts.passwords++;
    ways++;
  }
  for (const login of logins) {
    if (login.provider !== "github") {
      problems.push(`${user.id}: no ${login.provider} login here`);
      continue;
    }
    await addLogin(`github-${login.provider_id}`, "github", login.provider_id, user.id, null, login.created_at);
    counts.github++;
    ways++;
  }
  if (!ways) problems.push(`${user.id}: has no way to log in yet, and can set a password by mail`);
}

for (const { email, created_at } of signups) {
  counts.signups += await target.run("INSERT INTO newsletter_signups (email, created_at) VALUES (?, ?) ON CONFLICT DO NOTHING", [
    email,
    created_at.toISOString(),
  ]);
}

const total = async (sql: string) => Number((await target.all(sql, []))[0].n);
console.table({
  accounts: { old: users.length, added: counts.users, "there already": counts.already, "here now": await total("SELECT count(*) n FROM auth_users") },
  "with a password": {
    old: users.filter((u) => u.password).length,
    added: counts.passwords,
    "here now": await total("SELECT count(*) n FROM auth_accounts WHERE providerId = 'credential'"),
  },
  "with GitHub": {
    old: identities.filter((i) => i.provider === "github").length,
    added: counts.github,
    "here now": await total("SELECT count(*) n FROM auth_accounts WHERE providerId = 'github'"),
  },
  "newsletter sign-ups": { old: signups.length, added: counts.signups, "here now": await total("SELECT count(*) n FROM newsletter_signups") },
});
if (problems.length) console.log(`To look at:\n${problems.map((p) => `  ${p}`).join("\n")}`);
process.exit(0);
