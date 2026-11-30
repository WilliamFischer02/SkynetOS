---
updated: 2026-10-29
status: ACTIVE — scaffold stage. NOT previously in the codex index (found during an away-mode survey; JARVIS had no board visibility into this repo before today).
purpose: What JARVIS needs to know about BitRunners-Hub to route sessions and track state.
---

# BitRunners-Hub

Internal studio ops dashboard for Goob Entertainment Co.: one page showing live **Writing / Code /
Marketing** status plus a shared priority-sorted to-do board, so the small distributed BitRunners
team has a single "what's happening / what's next" surface. Repo: `C:/dev/BitRunners-Hub`. Sibling
to [[bitrunners]] (the game itself), not a replacement for it.

## Shape of the repo

Cloudflare Workers app: one Worker serves a Vite + React SPA, a Hono API under `/api/*`, D1 for
data, KV for caching, a 30-minute cron that polls a marketing Google Calendar (iCal), gated by
Cloudflare Access. `CLAUDE.md` carries the full locked architecture, API contract, and design spec
(cyberpunk-terminal aesthetic, to-do board as focal element, 45s poll, no websockets).

Ships as a **runnable skeleton**, per its own README: the API, D1 schema (`activity_log`, `todos`),
config, and a placeholder UI shell already work end to end; a `KICKOFF_PROMPT.md` hands a Claude
Code session the job of building the real UI and the cron/ingest wiring. `node_modules` is
installed and a `.dev-server.log` exists, so `npm run dev` has been run at least once — but whether
the real UI (replacing the placeholder `App.tsx`) has actually been built is unverified this pass;
no handoff.md or devlog was found to confirm progress past the skeleton.

## Build order (per CLAUDE.md, unverified against current state)

1. **P0** — install, create D1+KV, migrate, dev server runs, `/api/bootstrap` returns, to-do
   add/complete persists, then the real UI. Owner tests + deploys after this.
2. **P1** — cron iCal parser, GitHub Action + Writers Board ingest wired end to end.
3. **P2** — accessibility pass, error-state polish, to-do detail drawer.

## Owner-only setup (outside the repo, per README)

Cloudflare subdomain + Access app + service token, the marketing Google Calendar's iCal secret
URL, two Worker secrets (`HUB_INGEST_TOKEN`, `GCAL_ICAL_URL`), a GitHub Action in the BitRunners
repo posting to `/api/ingest/activity`, and a Writers Board save-hook doing the same.

## Next

1. Confirm which build-order phase is actually done — check for a `handoff.md`/devlog in the repo
   directly, or ask William, before routing a session here. (S)
2. If P0 is confirmed done, P1 (cron + ingest wiring) is the next real build step. (M)

## Landmines

- Locked stack: Workers (not Pages), D1 + KV only, no client-side router, no websockets, no added
  component library — flag before deviating.
- `wrangler.jsonc` routes/custom-domain are owner-managed; don't edit.
- `.dev.vars` is gitignored; production secrets go through `wrangler secret put`, never committed.

## Board

No board presence. `root`'s 4/4 phantom ceiling (unchanged — see [[skynetos]] and docs/06-ROADMAP.md)
already blocks BitRunners, Story Universe Map, AboveThem and WochIt from a slot; this is now a
sixth repo waiting on the same ceiling or a GoobOS-style room. No phantom proposed this pass.
