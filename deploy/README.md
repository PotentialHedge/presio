# Self-hosting Presio

One container, with everything it keeps in one folder. No other services.

> This describes the `main` branch, which becomes version 4. For version 3, with
> Supabase, see [the same file on the `3.x` branch](https://github.com/PotentialHedge/presio/blob/3.x/deploy/README.md).
> To run it on Cloudflare instead, see [`worker/README.md`](../worker/README.md).

## On your own machine or network

Anyone who can reach it can present; there are no accounts.

```bash
docker run -d --name presio -p 3001:3001 \
  -e PRESIO_MODE=local -e LOCAL_DATA_DIR=/data -e TRUST_PROXY=false \
  -v presio-data:/data \
  ghcr.io/potentialhedge/presio-local:1
open http://localhost:3001
```

Or with Compose, which sets all of that for you:

```bash
curl -fsSLO https://raw.githubusercontent.com/PotentialHedge/presio/main/local.docker-compose.yml
docker compose -f local.docker-compose.yml up -d
```

The image is for `linux/amd64` and `linux/arm64`; see
[Versions and upgrading](#versions-and-upgrading) for which tag to run. From a
checkout, `docker compose -f local.docker-compose.yml build` builds it from
source instead.

### Joining from other devices

Viewers on the same network join by scanning the QR code on the share screen.
Presio works out this machine's LAN address itself, so on a local install
there's usually nothing to configure — but it can only do that when it can see
the host's network, and a container on Docker's default bridge network can't:
every address it can see belongs to the container. In that case set
`PRESIO_PUBLIC_HOST` to the address other devices reach this machine on, read
at run time so it needs no rebuild:

```bash
docker run -d --name presio -p 3001:3001 \
  -e PRESIO_MODE=local -e LOCAL_DATA_DIR=/data -e TRUST_PROXY=false \
  -e PRESIO_PUBLIC_HOST=192.168.1.20:3001 \
  -v presio-data:/data \
  ghcr.io/potentialhedge/presio-local:1
```

On Linux, `--network host` works instead and needs no address at all — but not
on Docker Desktop, where the "host" is a Linux VM rather than your machine.
Without either, the share screen asks for the address once and remembers it.

To find the address, run this **on the host machine**, not inside the
container — it's the one on the network your phone or laptop is on, usually
starting `192.168.`, `10.` or `172.`:

| OS | Command |
| --- | --- |
| macOS | `ipconfig getifaddr en0` (Wi-Fi; try `en1` if that's empty), or System Settings › Network |
| Windows | `ipconfig`, then the `IPv4 Address` of the connected adapter |
| Linux | `hostname -I` (the first address), or `ip route get 1.1.1.1` and read `src` |

Append the port Presio is served on (`3001` above). Opening
`http://<that-address>:3001` on the other device directly works too. If it
doesn't connect, check that both devices are on the same network — guest Wi-Fi
and client isolation block it regardless of the address — and that the host
firewall allows the port.

## On a domain, with accounts

Put it behind a reverse proxy that serves https, passes WebSockets through and
sets `X-Forwarded-For` and `X-Forwarded-Proto` (Caddy, Traefik, nginx). Leave out
`PRESIO_MODE=local` and `TRUST_PROXY=false`, and set:

| Variable | |
| --- | --- |
| `PUBLIC_BASE_URLS` | Where people open it, e.g. `https://presio.example.com`. Several, separated by commas: links follow the one in use, the first one counts for search engines. |
| `PRESIO_AUTH=on` | Accounts. Sharing a deck then takes one. Needs https. |
| `SMTP_URL`, `MAIL_FROM` | To mail the codes that confirm an address or reset a password, e.g. `smtps://user:password@smtp.example.com` and `Presio <presio@example.com>`. |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | "Continue with GitHub", from an [OAuth app](https://github.com/settings/developers) with the callback `https://presio.example.com/api/auth/callback/github`. |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | A check against bots on signing up and in, by [Cloudflare Turnstile](https://developers.cloudflare.com/turnstile/). |
| `PRESIO_IP_HEADER` | The header with the visitor's address, if more than one proxy is in front (`cf-connecting-ip` behind Cloudflare). It must be one visitors can't set themselves. |
| `VIEWER_BASE_URLS` | See [below](#a-separate-address-for-viewers). |
| `ANALYTICS_URL` | An [Umami](https://umami.is) instance. |

Without `SMTP_URL` nobody can sign up by themselves. Create an account, or set a new
password for one, with:

```bash
docker exec presio npm run account -- set-password someone@example.com
```

### A separate address for viewers

The presenter's plugins run on every audience device. If audiences watch on an
address of their own, e.g. `viewer.example.com` beside `example.com`, plugins can't
reach what Presio keeps in someone's browser for the main one: their login, and
control of their own decks.

Point the second host name at the same container, and list it in
`VIEWER_BASE_URLS`, in the same order as `PUBLIC_BASE_URLS`. Join links and QR codes
then use it.

### Limits

Signing in, signing up and mailed codes are limited per visitor. Everything else is
not: put a limit on your proxy if the server is open to the internet.

## Versions and upgrading

Releases are `v*` git tags, published as container tags on
`ghcr.io/potentialhedge/presio-local`:

| Tag | Moves when | Use it for |
| --- | --- | --- |
| `:1` | any 1.x release | **Production.** Fixes and features, no breaking changes. |
| `:1.2` | any 1.2.x patch | Production, if you'd rather adopt minor releases deliberately. |
| `:1.2.3` | never | Reproducible deploys; you upgrade by editing the tag. |
| `:latest` | any release | Trying it out; the newest release regardless of major. |
| `:main` | every merge to `main` | Testing unreleased work. **Not for production** — no upgrade guarantees. |
| `:sha-<short>` | never | Pinning one exact build. |

Every published image carries a signed build provenance attestation and an
SBOM. Verify a build really came from this repository with:

```bash
docker buildx imagetools inspect ghcr.io/potentialhedge/presio-local:1 \
  --format '{{ json .Provenance }}'   # how and from what commit it was built
docker buildx imagetools inspect ghcr.io/potentialhedge/presio-local:1 \
  --format '{{ json .SBOM }}'         # what is inside it

# Releases from v1.2.0 onward also carry a Sigstore-signed attestation in
# GitHub's own store, which the CLI checks against this repository:
gh attestation verify --repo PotentialHedge/presio \
  oci://ghcr.io/potentialhedge/presio-local:1
```

### Upgrading

Data migrates **forward only**. The SQLite schema is versioned
(`PRAGMA user_version`, see `server/local/db.ts`) and the container applies any
outstanding migrations on start, copying the database to
`presio.db.bak-v<n>` in the data directory first. Starting an **older** image
against a newer data directory is refused rather than attempted, so roll
forward, don't roll back.

```bash
docker compose -f local.docker-compose.yml pull
docker compose -f local.docker-compose.yml up -d
docker compose -f local.docker-compose.yml logs presio | grep '\[local\]'
curl -fsS http://localhost:3001/healthz     # {"status":"ok", ..., "version":"1.2.3"}
```

Each release is tested for exactly this: CI boots the current release against a
data volume, writes a session, then boots the new build on the same volume and
reads it back.

### Backups

Everything lives under `LOCAL_DATA_DIR`: the SQLite database, the uploaded
PDFs and, with accounts, the key that signs logins (`auth-secret`). One volume is the whole backup:

```bash
docker run --rm -v presio-data:/data -v "$PWD:/backup" alpine \
  tar czf /backup/presio-data.tgz -C /data .
```

Restore by stopping the container and untarring back into the volume.

### From Presio 3 with Supabase

Start version 4 beside it, with accounts, on an empty data folder. Then bring the
accounts and newsletter sign-ups over, from a place that reaches the old Postgres:

```bash
docker exec presio npm run import-accounts -- "postgres://postgres:<password>@<host>:5432/postgres"
```

It only reads the old database. People keep their password or GitHub login, but sign
in once more; "Continue with GitHub" needs the new callback address in the OAuth app.
It prints what it added and whom it left out, and can be run again. Shared decks and
handout links don't come along. Decks kept in a browser are untouched as long as the
address stays the same.

### Reporting a problem

Include the output of `/healthz` (it reports the running version) and the
`[local]` lines from the container log.
