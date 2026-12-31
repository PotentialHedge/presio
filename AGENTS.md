# AGENTS.md

Coding agents working in this repository.

## Project

**Presio** — PDF presentation app (local-by-default + optional online sync).

- `client/` — Vite + React SPA
- `server/` — Express + SQLite; live sessions over WebSockets in `server/live/`; accounts in `server/accounts/` (Better Auth, off unless `PRESIO_AUTH=on`)
- `schema/` — JSON schemas for sidecar formats
- `worker/` — the same server on Cloudflare Workers, which runs presio.ch and presio.xyz; OpenTofu for it in `infra/`. See `worker/README.md`
- `vscode/` — VS Code extension previewing a deck with Presio's renderer (webview: `client/src/embed/`, see `vscode/README.md`)

## Agent-facing product APIs (runtime)

These are served live by the Express app (not static files):

| Path | Purpose |
|------|---------|
| `/llms.txt` | Agent index |
| `/llms-full.txt` | Present + check playbook |
| `/AGENTS.md` | Product agent brief |
| `/create.md` | Making a talk from scratch: agent workflow, Typst template |
| `/api.md` / `/openapi.json` | API docs |
| `/plugins.md` | Building a plugin: agent workflow, manifest, `window.presio` API |
| `/plugins/template/`, `/plugins/check.mjs`, `/sdk/v1/presio.d.ts` | Plugin template, checker and API types (built by `client/plugins/build.ts`) |
| `/robots.txt` / `/sitemap.xml` | Crawl discovery |
| `/.well-known/mcp.json` / `/mcp` | MCP tools `present_pdf`, `check_pdf`, `plugin_guide` |
| `POST /api/present` | Upload PDF → local handoff URL (update in place with `session_id` + controller token) |
| `POST /api/check` | Sidecar validity report |

Sources: `server/agent/content/`, `server/routes/agentDocs.ts`, `server/routes/mcp.ts`, `server/lib/presentHandoff.ts`.

Plugins: `client/public/plugin-frame.html` (frame + `window.presio` runtime), `client/src/lib/plugins/` (host), `client/plugins/` (built-in plugins in TS/React, bundled by `client/plugins/build.ts`), `client/public/plugins/` (plugin template), relay in `server/live/plugins.ts`.

## Dev

```bash
cd server && PRESIO_MODE=local npm run dev   # API
cd client && npm run dev   # SPA
```

The API keeps a SQLite file and uploads in `server/data/`, and needs no other
setup. See `deploy/README.md` for its settings, accounts included.

## Conventions

- Prefer local presentations (IndexedDB); server upload only for sync/claim/handoff
- Do not add tests unless asked
- Keep changes focused; match existing style
