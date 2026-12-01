# After Effects CEP panel (RenderDeck, Bolt CEP)

- Only RenderDeck is an Adobe extension. FormatPhantom is a web app and AE-Phantom_Suite is not on this machine.
- Stack: Bolt CEP (`vite-cep-plugin` 2.2) on Vite 6, React 19, TypeScript 5.8, Sass. Host is After Effects only (`AEFT`), CEP runtime 9, manifest 6.0; config in `cep.config.ts`.
- Package manager is yarn per the repo's CLAUDE.md (`yarn`, `yarn build`). A `pnpm-lock.yaml` and an `.npmrc` with `legacy-peer-deps=true` also exist; do not switch managers or regenerate lockfiles.
- `yarn build`: wipes `dist/`, runs `tsc -p tsconfig-build.json`, then a production Vite build into `dist/`.
- `yarn typecheck` checks both worlds: `tsconfig-build.json` (panel JS) and `tsconfig.jsx.json` (ExtendScript host). Run it, not a bare `tsc`, or host code goes unchecked.
- `yarn test` = `node --import tsx --test test/*.test.ts` (Node's built-in runner; there is no Vitest/Jest here).
- `yarn zxp` / `yarn zip` produce the signed package; `yarn dev` needs After Effects open and `yarn symlink` links the panel into the CEP extensions folder. Those only make sense on a machine with AE; leave them to the user unless asked.
- Two runtimes, two dialects. `src/js/` is modern TS/React running in CEP's Chromium with Node enabled (`--enable-nodejs --mixed-context`). `src/jsx/aeft/` is ExtendScript inside After Effects (an ES3 engine): TS syntax is transpiled, but there is no Promise, no DOM, no Node, and npm packages written for modern JS will not run there.
- The panel reaches the host only through typed `evalES` wrappers in `src/js/lib/host/`; host functions return typed JSON and stay small.
- Every host mutation is wrapped in `app.beginUndoGroup(name)` / `app.endUndoGroup()`; guard AE objects with `.isValid` and try/catch so the project is never left half-changed.
- Never assert AE-side behaviour from a build or a typecheck. Tag untested host paths `// MUST TEST IN AE (desktop)` and list them in `docs/STATUS.md` under "Needs desktop verification".
- The render driver sits behind the `RenderEngine` interface; UI code must not call the render queue directly.
- Licensing code (`src/js/lib/license/`) is gated by `LICENSE_ENFORCED=false` in development; nothing secret may ship in the `.zxp`.
- `cep.config.ts` has `jsxBin: "off"` and a placeholder signing password; do not treat it as a secret store and do not add real credentials there.
- Generated or fetched, never hand-edited: `dist/`, `reference/_vendor/` (gitignored vendor docs).
- No CI. State lives in `docs/STATUS.md` and `docs/DECISIONS.md`; update them with the change.
