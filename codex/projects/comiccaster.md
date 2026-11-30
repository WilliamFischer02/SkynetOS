---
updated: 2026-11-28 (away-mode pass, PLAN level)
---

# ComicCaster

Private comic/manga server for William's laptop + iPads. Goob Entertainment Co. personal tooling,
not a Goob product. Found this pass with zero prior codex/board presence.

## What it is
`Comics folder` → Komga (`localhost:25600`) → Tailscale Serve (private HTTPS, tailnet-only) → Yomu
on every iPad. CBR/CBZ dropped into one folder on the laptop; reading progress syncs server-side.
Repo: `C:/dev/ComicCaster`. Comic files themselves never go in the repo.

## State (per README checklist, dated 2026-11-17)
Done: Yomu on iPads, Tailscale paired, recon, comics folder created, Komga installed with
admin + reader accounts and auto-start, laptop kept awake on AC, Tailscale Serve HTTPS working.
Not done: every iPad actually connected in Yomu (Phase 6), acceptance tests — remote access, sync,
new-file detection, offline, reboot (Phase 7), and the handoff docs SETUP_GUIDE.md/RUNBOOK.md
(Phase 8).

## Next
1. Phase 6: connect each iPad in Yomu (Browse → + → Add Komga Server, no trailing slash on the URL).
2. Phase 7: run the acceptance checklist in `CLAUDE.md` §7, especially the mid-issue sync test
   (A vs B) since it decides whether Kavita/KMReader is needed instead of Komga's native sync.
3. Phase 8: write `docs/SETUP_GUIDE.md` and `docs/RUNBOOK.md`.

## Board
No board presence. Personal/LifeOS-shaped, not Goob-product-shaped — would most naturally sit
near `financeos`/`scheduleos`-style personal-tooling rooms, not root. No phantom proposed:
`root` is still 4/4 and no open personal-tooling room exists for it.
