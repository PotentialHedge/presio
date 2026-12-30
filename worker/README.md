# Presio on Cloudflare Workers

The Express app from `server/`, run by a Worker. `src/index.ts` stands where
`server/index.ts` does on Node.

It runs [presio.ch](https://presio.ch) and [presio.xyz](https://presio.xyz).
next.presio.xyz, staging.presio.xyz and staging.presio.ch show the same.

| | |
|---|---|
| `src/static.ts` | The client's files and `/schema`, answered before Express, with byte ranges |
| `src/room.ts`, `src/live.ts` | A live session as a Durable Object, and the way to it |
| `src/files.ts` | Decks and handouts from R2 at `/files/`, with byte ranges, and the page's uploads streamed into it |
| `src/accounts.ts` | `server/accounts/` with D1, Cloudflare's mail and these secrets |
| `src/storage.ts` | D1 and R2, behind the client local mode uses for SQLite and files |
| `src/limits.ts` | How often one visitor may try codes, guess or upload |
| `src/backup.ts` | The nightly copy of accounts |
| `src/turn.ts` | One upload parsed at a time; the next gets `503` with `Retry-After` |
| `src/site.ts` | `index.html` and the agent docs, which Node reads from disk |
| `scripts/assets.ts` | Builds the client into `dist/`, the files uploaded with the Worker |
| `wrangler.jsonc` | Settings, and the variables `server/` reads from `process.env` |
| `../infra/` | OpenTofu: the Worker's shell, its host names and routes |

## Run it locally

```bash
npm ci --prefix client && npm ci --prefix server && npm ci --prefix worker
cd worker && npm run build
npm run dev -- --var PUBLIC_BASE_URLS:http://localhost:8787
```

The database and files are local, in `.wrangler/`. `npm run build` again after changing the client; server changes reload.

## Deploy

Every push to `main` is deployed once the tests pass
(`.github/workflows/deploy-worker.yml`). By hand, with `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` set:

```bash
cd worker && npm run deploy
```

It builds the client first, and names the version after the commit (`/healthz`).
New migrations in `server/migrations/` are applied to D1 before the code goes out,
so each must work with the version still running.
`npx wrangler rollback` goes back to the version before.

## Secrets

Set once with `npx wrangler secret put <name>`; deploys keep them.

| | |
|---|---|
| `AUTH_SECRET` | Turns accounts on, and signs logins: any 64 random characters. A new one signs everyone out. |
| `TURNSTILE_SECRET_KEY` | Of the Turnstile widget whose key is in `wrangler.jsonc` |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | "Continue with GitHub". The OAuth app needs the callback `https://<host>/api/auth/callback/github`. |

Previews have none, so no accounts.

## Backups

D1 can go back to any minute of the last 30 days:

```bash
npx wrangler d1 time-travel restore presio --timestamp=2026-12-30T12:00:00Z
```

Should the database itself be gone, accounts and newsletter sign-ups are copied to
the bucket `presio-backups` every night, as SQL that adds what is missing:

```bash
npx wrangler r2 object get presio-backups/2026-12-30.sql --remote --jurisdiction eu --file backup.sql
npx wrangler d1 migrations apply presio --remote
npx wrangler d1 execute presio --remote --file backup.sql && rm backup.sql
```

The file holds addresses and password hashes: don't leave it lying around.

## Previews

Every pull request from this repository gets its own copy, linked in a comment and
deleted when it closes (`.github/workflows/preview.yml`). By hand:
`npm run preview -- some-name`. They share a database and a bucket, apart from the
real ones.

## Infrastructure

Needs [OpenTofu](https://opentofu.org) 1.10 or newer, and the same two variables:

```bash
infra/tofu.sh production plan
infra/tofu.sh production apply
```

`production.tfvars` lists the host names. State is in the R2 bucket named there,
which is made by hand, once: `npx wrangler r2 bucket create presio-tofu-state`.

The first time, apply, deploy, and apply again: a route can't point at a Worker
that has no code yet, so the first apply ends with an error about it.
