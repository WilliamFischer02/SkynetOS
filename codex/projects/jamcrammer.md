---
updated: 2026-10-30
status: ACTIVE
repo: C:/dev/JamCrammer
---

# JamCrammer

Screen-only Animal Jam Classic automation: pixels in (mss/WGC capture, OCR via winocr), ordinary
OS-level mouse/keyboard out. Hard boundary (own CLAUDE.md §3): no memory access, no packet
access, no patching, no disguise, clicks only inside the AJC client area, never store/type
credentials. A one-person build (William + Claude), Python 3.14, `.venv`, ruff+mypy strict on
`jamcrammer/core`/`jamcrammer/platform`, pytest.

Found 2026-10-29 by an away-mode pass with zero prior codex or board presence — same pattern as
DollyGrip/AE-Phantom_Suite/StatPopperLIVE before it. A phantom (`ph_jamcrammer`, store.repo) was
proposed on `root` the same pass, filling the slot StackAssembler's 2026-10-26 retirement freed;
root is 4/4 again. Needs William's tick/dismiss.

## State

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

## Next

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

## Blockers

- Live acceptance on Best Guess — nobody has watched a round play yet. (Derby's equivalent
  blocker is resolved: 71 races farmed live 2026-10-29.)
- The Mystery Below's three 2026-10-30 fixes are unverified by a second live run.
- Several captures are William-only (see Next item 5); the Adventures bots can't proceed past
  research without them.

## Open questions (asked 2026-10-26, defaults in use)

- ntfy phone pushes + topic? (default: off)
- Owns the Double Up den arcade machine? (default: no; entry route Games menu → Sol Arcade)
