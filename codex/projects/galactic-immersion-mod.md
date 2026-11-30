---
updated: 2026-11-28 (away-mode pass, PLAN level)
---

# Galactic Immersion (GalacticImmersionMod)

Goob Entertainment Co. mod: a Frosty (`.fbmod`) UI-category mod for STAR WARS Battlefront II
(2017) — in-helmet POV HUDs per faction, first-person camera for third-person-locked characters,
redesigned damage/hit/objective indicators. Credited `a Mod by @bingusthewizard69`. Found this pass
with zero prior codex/board presence.

## State (per README, dated 2026-10-30)
Research and planning complete; nothing built in Frosty yet. Implementation starts at M0/M1 per
`docs/08_ROADMAP.md`. Key unknowns are tracked as spikes in `docs/09_RISKS_AND_UNKNOWNS.md`
(resolve by testing in Frosty + Kyber, not by guessing — results get written back there with
date + evidence path).

## Next
1. Resolve the M0/M1 spikes in `docs/09_RISKS_AND_UNKNOWNS.md`.
2. First real Frosty edit, recorded in `src/frosty/ASSET_MAP.md` (the `.fbproject` itself is opaque).
3. First crispness-gated HUD asset through the SVG → `render_svg.py` → `check_crisp.py` →
   `png_to_dds.py` pipeline.

## Board
No board presence. Same shape as the other Goob Entertainment Co. repos waiting on a GoobOS room
(BitRunners, Story Universe Map, JamCrammer already hold root's 4/4). No phantom proposed — no
open slot anywhere this would fit.
