# Presio on Cloudflare Workers

The Express app from `server/`, run by a Worker. `src/index.ts` stands where
`server/index.ts` does on Node.

**Not finished**: there is no database, file storage or live session here yet.
Decks kept in the browser work; the routes that need the rest answer `501`
(`server/routes/unavailable.ts`) and the page doesn't offer them. It is deployed
at [next.presio.xyz](https://next.presio.xyz) as a test version, which
staging.presio.xyz and staging.presio.ch show too.

| | |
|---|---|
| `src/static.ts` | The client's files and `/schema`, answered before Express, with byte ranges |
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

`npm run build` again after changing the client; server changes reload.

## Deploy

Every push to `main` is deployed once the tests pass
(`.github/workflows/deploy-worker.yml`). By hand, with `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` set:

```bash
cd worker && npm run deploy
```

It builds the client first, and names the version after the commit (`/healthz`).
`npx wrangler rollback` goes back to the version before.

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
