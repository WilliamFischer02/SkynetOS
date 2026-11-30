---
updated: 2026-11-12
status: ACTIVE — real, substantial, actively-worked repo; zero board/codex presence until this pass
purpose: What JARVIS needs to know about DeadByMapper to route sessions and track state.
---

# DeadByMapper

A Windows companion app for Dead by Daylight: a glanceable, always-on-top live minimap pane during
trials (player position, generators, exit gates, killer proximity from the heartbeat) and a
dashboard outside trials (game link, sensor health, calibration, map library). Owner: William
Fischer / Goob Entertainment Co. Repo: `C:/dev/DeadByMapper`. Found this pass with zero prior
codex or board presence — same pattern as DollyGrip/LociBook/WochIt/AboveThem/JamCrammer/
GalacticImmersionMod before it.

**Hard rule governing the whole project (docs/FAIR_PLAY.md, CLAUDE.md §0):** observe-only. Never
reads/writes game memory, injects DLLs, hooks DirectX, sniffs packets, decrypts the game's log, or
shows anything the player couldn't already perceive. The game's log file is intentionally never
decrypted even though it would make map/trial detection trivial — a `fair-play-reviewer` subagent
audits every milestone for this.

## State as of 2026-11-11 evening round (CLAUDE.md §1, docs/HANDOFF.md)

Nine-lane multi-agent studio (`.claude/agents/`, Opus/high effort: capture, input, localization,
vision/perception, audio, UI, map-data, release, lead). Core/events/bus/clock/geometry implemented
and tested; this is the one hard contract (`core/events.py`).

- **Verified on William's real hardware**, not just simulated: process/window tracking, capture,
  raw input, audio loopback, perception (map name OCR from the intro title, HUD generator counter,
  action labels, own status, teammates' hooks, exit-gate timer, the Visual Terror Radius heart,
  optical flow) — on 3 recorded survivor trials (two held out), 1920x1080/HUD100/English only.
- **Audio cue detection is deliberately unpublished**: every learned sound cue (generator, hook,
  sacrifice, gates) is `withheld` because none has cleared its own held-out accuracy bar yet
  (best so far: generator 53% detected / 24% precision). The HUD remains the authority until a cue
  clears the bar — an explicit, tested discipline against overclaiming.
- **Map data**: 38 of 47 real maps are `partial` (real metric outline + a community callout
  overlay); 9 are still `stub` (multi-floor/unsourced). No generator/gate positions yet — those are
  meant to be learned from play, not sourced.
- **Localization**: on authored maps it locks with 0% false-LOCKED; on real (outline-only) maps it
  has never reached LOCKED on the six recorded trials, only a low-confidence ESTIMATE — self-
  improvement from play (automatic placement) is not built yet.
- **Learn mode**: sessions (video + game audio + gated input) are recorded locally, digested
  between trials in a separate process (idle priority, paused during a live trial), then pruned.
  This is the mechanism meant to eventually fix both the audio-cue and map-localization gaps above.
- **Packaging**: the installed exe is still at commit `ec01b38` (2026-11-11 01:35) — the entire
  2026-11-11 evening round (better perception model, portrait-based status reading, audio v3,
  mouse_yaw v4) is built and tested but **not yet built into an exe or installed**, because
  William's own running copy blocked the rebuild.

## Next

1. **Rebuild and reinstall** (`packaging/build.ps1`) now that the evening-round code is sitting
   un-shipped — needs William's copy of the app closed first (S, his hands: one close + one script
   run).
2. **A measured calibration walk-in** for the mouse-turn-rate discrepancy: three clean trial
   closures disagree by up to 11% and nobody has isolated why yet (`tools/bench_turn_rate.py`);
   docs/HANDOFF.md names "the owner's calibration recording" as the next step. Needs a short,
   scripted recording session from William (S).
3. **A killer-distance-in-metres measurement**: the heartbeat/terror-radius model is unmeasured
   past "near" vs. not; one measured walk-in from William would calibrate it (S).
4. **Two more sessions where a generator actually finishes**, needed to clear the generator/gates
   sound cues out of `withheld` (M, play sessions, not agent work).
5. **Real on-screen UI validation**: the dashboard/pane have only been rendered offscreen
   (`QT_QPA_PLATFORM=offscreen`) for tests so far — nobody has looked at them on the real display
   yet (S, William's eyes).

## Board presence

None yet. `root`'s one open phantom slot (3/4 since StackAssembler's retirement, 2026-10-26) is
already contested by six other real, confirmed repos waiting for board presence — BitRunners,
Story Universe Map, JARVIS Voice (all unticked since 2026-09-16/25), AboveThem, WochIt,
JamCrammer, GalacticImmersionMod. DeadByMapper makes it seven real repos for one slot; no phantom
proposed this pass, consistent with the standing judgment call on FormatPhantom/AboveThem/WochIt
before it — this is William's call (free more root slots, or stand up a themed room), not a
guess an away-mode pass should make.
