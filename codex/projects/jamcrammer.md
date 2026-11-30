---
updated: 2026-11-05
status: ACTIVE — M0-M11 built per CLAUDE.md (2026-10-29); live acceptance runs in progress, real bugs found live
owner-node: none yet — no codex/board presence until this pass
---

# JamCrammer

Windows desktop app (Python 3.14, PySide6) that automates **Animal Jam Classic** while William is
away: screen-capture + OCR + OS-level input only (no memory reads, no packet injection, no login
automation — see `docs/KICKOFF.md` §3 for the hard boundaries). Repo: `C:/dev/JamCrammer`. Found
this pass with **zero prior codex or board presence** — a real, large, actively-developed repo
(package tree, pytest suite, `.venv`, pyproject, two machines synced via `scripts/sync_state.py`)
that the codex index never listed.

## What it does
Three modes — **Best Guess Hunter** (watches for the rotating Best Guess Game party, auto-joins,
farms it with OCR + a self-learning fact bank), **Arcade Farmer** (Double Up primarily, Jamaa
Derby secondary), **Opportunist** (farms arcade between Best Guess checks) — plus a **Learn**
system that calibrates itself from William's own recorded play. Full design: `docs/KICKOFF.md`
(538 lines, the real source of truth); `CLAUDE.md` is the session entry point.

## State (from `handoff.md`, last entry 2026-11-03)
- M0–M11 are built and unit/simulation-tested. Live runs are now happening and surfacing real
  bugs, not just design gaps:
  - **Logout bug (live, unresolved as of 2026-11-02 night run):** the app can get logged out
    mid-farm with no "still playing?" popup seen in kept frames (happened repeatedly during a
    `pilot` mapping session too — 11:17, 11:40, 14:11, 14:30 on 2026-11-03). Root cause still
    open: mouse keepalive not yet proven sufficient; a server-side kick (second login elsewhere)
    is the other live hypothesis.
  - **Fixed this pass (2026-11-03, built but "none seen live yet" per handoff):** stats reading
    `None` on the first Start after an app restart (`_already_in_arena` / `_on_derby_track` read
    a preview-loop snapshot that's `None` right after `start_capture()`); live stat tiles stayed
    at 0 while a farm ran because `state.stats[...]` was only written after `farmer.run()`
    returned.
  - A new sub-project, **adventure bots** (`docs/ADVENTURES.md`), is now the active front: a
    `pilot` driver maps and plays "The Mystery Below" by rebuilding the level picture from
    thousands of kept frames (pairwise registration + pose graph), walking a world grid with A*,
    and doing the level's acts (crystals, mushroom-bridge blooms, cracked-rock smashes). This is
    well past the original KICKOFF scope and is where most of November's work has gone.
- Two machines kept in sync by `scripts/sync_state.py export|import` (never git) for gitignored
  state (config, profiles, answer bank, replay records); the laptop works on a `laptop` branch
  that must never push/merge Derby or Best Guess changes (the PC versions are canonical).

## Blockers
- The live logout bug blocks unattended long-session farming/mapping — every pilot or farm run
  risks ending early with no clean signal why.
- The Mystery Below world-build is mid-flight: start area rebuilt and committed; the main chamber
  rebuilt (8,973 frames) and installed; the long-haul driver was mid-run (105/693 lattice stops,
  16 crystals lit) as of the last handoff entry. Mushroom bridges, cracked rocks, and the door are
  still open.

## Next
1. Resolve the logout root cause (keepalive vs. server-side kick) — blocks everything unattended.
2. Finish the Mystery Below long-haul driver's pass, `pilot rebuild` over all sessions, review the
   picture for cracked rocks and the door, then `docs/ADVENTURES.md`'s second target: The
   Forgotten Desert.
3. Get the still-outstanding live acceptance runs done with William present (30-min `hunt
   --no-join`, `input-test`, `activity-test`, Learn sessions for Best Guess / Double Up / Derby —
   KICKOFF §15 milestones M3/M7/M8 acceptance checks were unit/replay-verified but not yet live).
