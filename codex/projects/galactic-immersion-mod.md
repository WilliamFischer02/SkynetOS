---
updated: 2026-11-05
status: ACTIVE — M0 partial, M1 discovery spikes mostly done (2026-10-30); no HUD built in Frosty yet
owner-node: none yet — no codex/board presence until this pass
---

# Galactic Immersion (Battlefront II HUD / first-person overhaul)

A Frosty (`.fbmod`, UI category) mod for Star Wars Battlefront II (2017): in-helmet POV HUDs per
faction, first-person camera for characters the game locks to third-person, and redesigned
damage/hit/objective indicators. A Goob Entertainment Co. mod, credited `@bingusthewizard69`.
Repo: `C:/dev/GalacticImmersionMod`. Found this pass with **zero prior codex or board presence** —
real repo (.git, CLAUDE.md, CHANGELOG, ~300 tracked files: docs/, research/, references/,
assets/hud/, src/tools/, src/frosty/, src/reshade/) that the codex index never listed.

## What it does
Pipeline: SVG source → `render_svg.py` (exact pixels) → `check_crisp.py` (hard no-blur/no-resample
gate) → `png_to_dds.py` → Frosty import → Bundle Manager → `.fbmod` export, tested in Frosty Mod
Manager and Kyber. Per-faction visor layouts live as JSON specs in `assets/hud/layouts/`. Full
plan: `docs/00_PROJECT_OVERVIEW.md` onward (numbered 00–11); roadmap in `docs/08_ROADMAP.md`.

## State (from `docs/08_ROADMAP.md` and `CHANGELOG.md`, dated 2026-10-30)
- **M0 (environment) partial:** Frosty Editor/Mod Manager 1.0.6.3, Python/Pillow/numpy, resvg,
  texconv installed; repo created with `git lfs`. Still missing and needs William: Bundle Manager
  and Mophead's Plugins & Tools Collection (both Nexus downloads), the Blueprint Editor binary.
  No Frosty project (`.fbproject`) confirmed loaded in the actual Frosty GUI yet — one was
  generated headlessly by a custom tool (`frostyq project`) but never opened by a human to verify
  it loads.
- **M1 (discovery spikes) mostly done, all 2026-10-30:** asset map of HUD widgets done headlessly;
  a new HUD element proven to render in-game (Route A, appending to the registered
  `DefaultSoldierHudWidget`); a dedicated visor host screen proven to draw beneath the real HUD;
  first-person-by-default proven for soldiers (one bool flip in a shared camera-aimer prefab) —
  this is the piece of William's original ask that's furthest along. Still open: first-person for
  3P-locked heroes (saber heroes specifically), and indicator anatomy (vector vs. texture) for
  damage arcs.
- **Nothing shipped in Frosty itself yet** — every M1 result above came from a headless C# tool
  (`src/tools/frostyq`) reading the shipped FrostySdk.dll, not from hand-editing in the Frosty GUI.
  CHANGELOG still reads "No mod built yet."

## Blockers
- Bundle Manager and Mophead's Plugins (Nexus downloads) and the Blueprint Editor binary need
  William to fetch — no further headless discovery work can proceed to building the actual visor
  screen without them.
- The generated `.fbproject` has never been opened in the real Frosty Editor to confirm it loads;
  that's a single first-launch check only William (or a desktop-automation session) can do.

## Next
1. Get Bundle Manager + Mophead's Plugins installed (William's Nexus downloads), then confirm the
   generated `.fbproject` opens cleanly in Frosty Editor — this unblocks everything past M1.
2. Finish the two open M1 spikes: S3b (first-person for saber heroes) and S4 (indicator anatomy —
   vector or texture, where the timing/alpha lives).
3. Start M2's vertical slice: pick `empire_stormtrooper` or `republic_clone` (William's call) and
   take one faction's visor + 3 restyled elements end-to-end through the real Frosty pipeline into
   a testable `.fbmod` 0.1.0.
