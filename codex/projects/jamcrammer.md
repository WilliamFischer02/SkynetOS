---
updated: 2026-11-05 on the PC; 2026-10-30 on the laptop. Both write-ups are below, whole (merged 2026-11-30)
status: ACTIVE — M0-M11 built per CLAUDE.md (2026-10-29); live acceptance runs in progress, real bugs found live
owner-node: none yet — no codex/board presence until this pass (PC, 2026-11-05). The laptop's pass of 2026-10-29 proposed `ph_jamcrammer` on root: see its write-up below
repo: C:/dev/JamCrammer
---

# JamCrammer

Two machines each wrote this file without the other's: the laptop on 2026-10-29/30 and the PC on
2026-11-05. Merged 2026-11-30 with nothing dropped, newest first. Where the two disagree (found
date, board presence, what is proven live), each is what its machine saw on its date. Not
reconciled against the repo by the merge.

## Written on the PC, 2026-11-05

Windows desktop app (Python 3.14, PySide6) that automates **Animal Jam Classic** while William is
away: screen-capture + OCR + OS-level input only (no memory reads, no packet injection, no login
automation — see `docs/KICKOFF.md` §3 for the hard boundaries). Repo: `C:/dev/JamCrammer`. Found
this pass with **zero prior codex or board presence** — a real, large, actively-developed repo
(package tree, pytest suite, `.venv`, pyproject, two machines synced via `scripts/sync_state.py`)
that the codex index never listed.

### What it does
Three modes — **Best Guess Hunter** (watches for the rotating Best Guess Game party, auto-joins,
farms it with OCR + a self-learning fact bank), **Arcade Farmer** (Double Up primarily, Jamaa
Derby secondary), **Opportunist** (farms arcade between Best Guess checks) — plus a **Learn**
system that calibrates itself from William's own recorded play. Full design: `docs/KICKOFF.md`
(538 lines, the real source of truth); `CLAUDE.md` is the session entry point.

### State (from `handoff.md`, last entry 2026-11-03)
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

### Blockers
- The live logout bug blocks unattended long-session farming/mapping — every pilot or farm run
  risks ending early with no clean signal why.
- The Mystery Below world-build is mid-flight: start area rebuilt and committed; the main chamber
  rebuilt (8,973 frames) and installed; the long-haul driver was mid-run (105/693 lattice stops,
  16 crystals lit) as of the last handoff entry. Mushroom bridges, cracked rocks, and the door are
  still open.

### Next
1. Resolve the logout root cause (keepalive vs. server-side kick) — blocks everything unattended.
2. Finish the Mystery Below long-haul driver's pass, `pilot rebuild` over all sessions, review the
   picture for cracked rocks and the door, then `docs/ADVENTURES.md`'s second target: The
   Forgotten Desert.
3. Get the still-outstanding live acceptance runs done with William present (30-min `hunt
   --no-join`, `input-test`, `activity-test`, Learn sessions for Best Guess / Double Up / Derby —
   KICKOFF §15 milestones M3/M7/M8 acceptance checks were unit/replay-verified but not yet live).

## Written on the laptop, 2026-10-30

Screen-only Animal Jam Classic automation: pixels in (mss/WGC capture, OCR via winocr), ordinary
OS-level mouse/keyboard out. Hard boundary (own CLAUDE.md §3): no memory access, no packet
access, no patching, no disguise, clicks only inside the AJC client area, never store/type
credentials. A one-person build (William + Claude), Python 3.14, `.venv`, ruff+mypy strict on
`jamcrammer/core`/`jamcrammer/platform`, pytest.

Found 2026-10-29 by an away-mode pass with zero prior codex or board presence — same pattern as
DollyGrip/AE-Phantom_Suite/StatPopperLIVE before it. A phantom (`ph_jamcrammer`, store.repo) was
proposed on `root` the same pass, filling the slot StackAssembler's 2026-10-26 retirement freed;
root is 4/4 again. Needs William's tick/dismiss.

### State

M0–M11 built and committed: capture/input/safety primitives, Popup Watchdog, Anti-AFK,
notifications, Gem Ledger, Party Watcher + Hunter, PySide6 GUI, Learn (recorder, inbox ingest,
analysis, report, review wizard, replay harness), Calibration canvas + gate, Double Up / Jamaa
Derby / Gem Ball / Swoopy farmers, Opportunist, Best Guess Phase C. 131+ tests, ruff+mypy clean.

Two machines: the PC and a laptop (Lenovo 83LY, 2560x1600 @ 200%, AJC maximized to a 2560x1459
client). Gitignored state (config, profiles, answer bank, replay records) moves between them via
`scripts/sync_state.py export|import` through OneDrive, never git.

**Laptop bring-up, today (2026-10-29):** fixed a fresh-clone `.venv`-missing silent failure in
`run.bat`, an `emit()` keyword collision on first engine start, a letterbox-vs-height-fit stage
mapping bug (AJC fits height and crops sides, not the assumed `min(w/1920, h/1080)` letterbox),
and a focus bug that let the GUI eat keystrokes meant for AJC. Verified on the laptop: full test
suite, ruff, mypy, GUI renders crisply at 200%, a live Jamaa Township frame reads correctly
(party hat, games, den click points, room-name OCR). **Not yet verified on the laptop:** a live
Derby race or Best Guess round — colour thresholds were measured at 1920x1080 and are now applied
through a 2560→1920 downscale.

**Best Guess** calibrated 2026-10-26 (dense replay 97.5% over 396 frames, gate unlocked, 10-fact
answer bank). Still not watched live by William on either machine.

**Jamaa Derby — now live-proven on the laptop (2026-10-29).** A long farming run (16:24-17:56)
completed 71 races: 36 first/21 second/8 third/4 fourth/2 unread, 8,575 gems, 2.8 stumbles/race.
Two learner bugs found from that data (clipped 3-column bands misclassed as 2-column;
misattributed stumbles on tight band pairs) and fixed on the laptop branch, not yet re-verified by
a fresh run. William's 5 Learn sessions were also analysed (108 bands, 12 stumbles) to set
per-obstacle jump-lead timing. Blocker is now narrowed to Best Guess only.

**Den Planner** (2026-10-27): one mode that reads time-until-Best-Guess from the tray or a typed
value, navigates to the den, farms Jamaa Derby in PRO until 90s before Best Guess, leaves at a
leaderboard, polls My Parties every 20s, and joins/farms Best Guess. Desktop shortcut
`JamCrammer.lnk`.

**Adventures — The Mystery Below route farmer (v0) built and first live-attempted, 2026-10-29
23:24, fixed 2026-10-30.** Replays William's longest finished Learn recording (31 min, Hard,
solo, 4291 steps) as a route with minimap-drift course-keeping and objective-banner gating. The
first live start from the den surfaced three real bugs (a user-turn that never ended because
nothing was being injected to reset it; a cold start misreading a stationary room as the route's
own ending frame; the pre-banner menu footage being treated as in-adventure) — all three fixed on
the laptop branch (`modes/adventures/replay.py`, `route.py`, `app/engine.py`, `core/config.py`),
not yet re-run live to confirm. The Forgotten Desert is listed and gated the same way but has no
route farmer yet.

### Next

1. **Re-run The Mystery Below from the den** to confirm 2026-10-30's three fixes hold — this is
   the newest, least-proven piece in the repo.
2. Watch William's first live Best Guess round — the one calibrated farmer still never seen live
   (Derby's equivalent gap closed 2026-10-29).
3. M3 acceptance away-run: `hunt --no-join --duration 1800` (needs William absent — fits an
   away-mode window). With him present: `input-test`, `activity-test`.
4. A Double Up Learn session (`learn --target double_up`) to build that gate.
5. Waiting on William: a My Parties banner screenshot while Best Guess is listed (template),
   popup screenshots (still-playing/logged-out/Play Now), 3 solo Mystery Below recordings,
   Forgotten Desert membership answer + lobby/in-game screenshots.

### Blockers

- Live acceptance on Best Guess — nobody has watched a round play yet. (Derby's equivalent
  blocker is resolved: 71 races farmed live 2026-10-29.)
- The Mystery Below's three 2026-10-30 fixes are unverified by a second live run.
- Several captures are William-only (see Next item 5); the Adventures bots can't proceed past
  research without them.

### Open questions (asked 2026-10-26, defaults in use)

- ntfy phone pushes + topic? (default: off)
- Owns the Double Up den arcade machine? (default: no; entry route Games menu → Sol Arcade)
