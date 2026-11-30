# Electron + electron-vite + TypeScript (SkynetOS)

- Only SkynetOS uses this stack: Electron 44, electron-vite 2, Vite 5, TypeScript 5.9, React 18, PixiJS 8, Vitest 2, electron-builder 26. ESM package (`"type": "module"`); the main bundle is emitted as CJS `index.cjs`.
- Node >= 22.5 required (`engines`); this machine has Node 24, CI uses Node 24. Package manager is npm with `package-lock.json`; use `npm ci`, never yarn/pnpm.
- Gate: `npm run verify` = typecheck, validate:board, paths:check, assets:bake, validate:assets, vitest. Run it before calling anything done. Note it rewrites `assets/atlas/` (bake step).
- Tests alone: `npm test` (`vitest run`). Typecheck alone: `npm run typecheck`.
- Dev: `npm run dev` (electron-vite, renderer HMR). It opens a window and does not exit; run it in the background or leave it to the user.
- Compile only: `npm run build:app` writes `out/` (main, preload, renderer).
- Fast package: `npm run pack` -> `release/win-unpacked/SkynetOS.exe`, no installer.
- `npm run build` is NOT a quick compile: it is `dist` = verify + icon + build + NSIS installer into `release/`. `npm run release` also bumps the version. Do not run either unless asked.
- TS helper tools run through `vite-node --config vitest.config.ts tools/<x>.ts`; `.mjs` tools run with plain `node`.
- Never hand-edit: `assets/atlas/` (baked by `npm run assets:bake`), `assets/vendor/` (downloaded sheets, never edited, never loaded by the app), `out/`, `release/`, `package-lock.json`.
- Sprites are declared in `assets/sprites/manifest.json`; the app loads only the baked atlas.
- Board data is JSON in `board/` validated against `schema/board.schema.json` by `npm run validate:board`. Change the schema and `packages/shared/types.ts` together.
- `npm run paths:check` (`tools/portable-paths.mjs --check`) is part of verify; `npm run paths:portable` is its fixing mode.
- CI: `.github/workflows/build.yml`, GitHub-hosted `windows-latest`, on push/PR to `main`: `npm ci`, `npm run verify`, `npm run build:app`, `npx electron-builder --win nsis --publish never`, uploads the installer, and on a push to `main` publishes a rolling build. A red verify blocks the installer.
- Two machines share this repo; after a pull run `npm install` before trusting a failing build.
