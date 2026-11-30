# Web apps and sites (Vite / Astro / Cloudflare / Vercel)

- Package manager differs per repo and is not interchangeable: npm + `package-lock.json` (FormatPhantom, BitRunners-Hub, GoobEntertainmentSite, DirtyPlush); pnpm 10.33 + `pnpm-lock.yaml` (BitRunners). Never hand-edit a lockfile or switch managers. Machine has Node 24 and pnpm 11.5.1 (BitRunners pins `pnpm@10.33.0` in `packageManager`); CI uses Node 22 (StatPopperLIVE: Node 20).
- `dist/`, `.astro/`, `.wrangler/`, `.turbo/` are generated. `.dev.vars` and `.env*` hold secrets: never read, print or commit them.
- Deploys are live production. Do not run `npm run deploy`, `wrangler deploy`, or `db:migrate:remote`, and do not push to a deploy branch, unless asked in this conversation.

FormatPhantom (React 19, Vite 8, TypeScript 6, Tailwind 4, Vitest 4; Cloudflare Pages + Pages Functions in `functions/`, Supabase)
- Gate, in CI order: `npx tsc -b`, `npm run lint`, `npm test -- --run`, `npm run build`, `npm run check:links`, `npm run check:meta`. Output `dist/`.
- `npx tsc -b` covers app, Functions and the email worker; `npm run build` alone does not typecheck Functions.
- CI `ci.yml` runs on a SELF-HOSTED runner (`["self-hosted","linux"]`, WSL on the owner's PC) unless repo variable `CI_RUNS_ON` is set; if that PC is off, runs queue forever. `main-heartbeat.yml` (GitHub-hosted) watches for that. Run the gate locally; do not wait on CI.
- Pushes that touch only `**/*.md`, `.claude/**`, `reports/**`, `docs/**` start no CI run.
- Never edit existing files in `supabase/migrations/`; add new migrations only. Service-role keys stay in Pages Functions; client code uses the anon key.
- Repo moved to the `Goob-Entertainment-Co` org; the old owner path returns 403/404. Never use `--no-verify`.
- Despite the name, this is a web app, not an Adobe plugin.

BitRunners (pnpm + Turborepo: `apps/web`, `apps/server`, `packages/ascii|game-core|shared`; Biome, Vitest 2)
- `pnpm install --frozen-lockfile`, then `pnpm lint` (Biome), `pnpm typecheck`, `pnpm build`. That is exactly what `ci.yml` runs (GitHub-hosted, on `main` and `claude/**`). `pnpm test` exists but CI does not run it.
- `typecheck` and `build` depend on upstream package builds (`^build`); run them through turbo from the root, not `tsc` inside one package.
- A push to `main` deploys Cloudflare Pages and, via `deploy-server.yml`, the Fly server. Work on the branch named in the repo's CLAUDE.md.

BitRunners-Hub (Cloudflare Worker with static assets, not Pages; Vite 6, React 18, Hono, D1, KV; wrangler 4)
- `npm run build`; no tests, no CI. Local D1: `npm run db:migrate:local`. After changing bindings in `wrangler.jsonc` run `npm run cf-typegen`.
- Auth is the Cloudflare Access email header; local dev falls back to `DEV_EMAIL` from `.dev.vars`. Keep that fallback and never honour it in production.

GoobEntertainmentSite (Astro 7 static build served by a Worker; wrangler 4)
- `npm run build` -> `dist/`; `npm run check` (astro check) is the only verification; no tests, no CI.
- `trailingSlash: 'always'` plus the Worker's `force-trailing-slash`: internal links need the trailing slash. `assetsInlineLimit: 0` is deliberate: the CSP allows same-origin files only, so fonts and images must never become `data:` URIs.
- `/api/*` is handled by `worker/index.ts` before assets.

DirtyPlush (Vite 6, React 18, Tailwind 4, plain JS)
- `npm run dev` / `npm run build`; no tests, lint or CI. It reads and writes the user's Obsidian vault through the browser folder picker; never overwrite existing vault files.

StatPopperLIVE (no package.json; Python build script emits a static site served by Vercel)
- Never edit `site/` or `vercel.json` by hand. Edit `src/`, `data/` or the templates in `tools/build_site.py`, run `python tools/build_site.py`, and commit `site/` + `vercel.json` with the source change.
- Checks (also `check.yml`, GitHub-hosted): `python tools/build_site.py --check`, `node test/replay.test.js`, `node test/basketball.test.js`, `python test/e2e_site.py`. On Windows use `python` (not `python3`) and set `PYTHONIOENCODING=utf-8` for the e2e run.
- `src/spb.js` must stay one self-contained IIFE with no imports. Nothing may fetch statbroadcast.com from a server or script.
