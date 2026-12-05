---
updated: 2026-12-02
status: ACTIVE — M0-M9 done or built, M10 installer manifest fixed but still unrun, M11 FinanceOS still blocked on ledger.json, M12 Mail still blocked on Gmail re-auth, M13 JARVIS Voice built through M13.7 still unheard by a real mic, M14 Console built and its first live launch happened 2026-12-01, the gesture/Workbench track (docs/13-14) had two full build waves merged into `main` the same day. Rewritten by an away-mode pass: the prior version (dated 2026-10-29) had drifted five weeks behind `handoff.md` and docs/06-ROADMAP.md, which stayed current. This file now tracks state only and points there for detail.
purpose: What JARVIS needs to know about SkynetOS itself (the program you're running in) to route sessions and track state. See docs/06-ROADMAP.md for the authoritative milestone detail and the away-mode pass log; this file tracks state only.
---

# SkynetOS

The program this codex belongs to: a Windows desktop app rendering an overhead pixel-art
motherboard where every visual component binds to a real agent, repo, folder or file on this
machine. Repo: `C:/dev/SkynetOS`. `CLAUDE.md` is the build contract; `docs/01` through `docs/11`
are normative. `handoff.md` at repo root is rewritten every session — read it first, it is more
current than this file. `docs/06-ROADMAP.md` carries a long-running away-mode pass log at its top;
read that before assuming this file or a stale handoff is the latest word.

## State (milestone summary; see docs/06-ROADMAP.md for full detail and evidence)

- **M0-M4**: done.
- **M5-M7**: done.
- **M8 Supervision + scheduling**: scheduler, catch-up, `agent.run`, journal/handoff generation,
  Windows toasts all built and running (toasts unseen on screen as of the last check). The
  supervision loop over *live* sessions (needs headless `claude -p` sessions) is still open.
- **M9 Remote**: R1-R3 built, Tailscale configured on the desktop, pairing/tokens/audit log done.
  Never tried against a real iPhone. R4 (session streaming) and R5 (native wrapper) not built.
- **M10 Installed program**: `release/SkynetOS-0.1.0-x64.exe` built 2026-09-21. William has not
  installed, pinned, or run an update yet. No code signing.
- **M11 FinanceOS**: room + ledger backend + report tool built 2026-09-23. `ledger.json` still does
  not exist — every weekly review (confirmed running as of 2026-10-25) comes back NO LEDGER YET.
  This is the single blocker and has been for a month.
- **M12 Mail**: designed and surveyed only (one read-only Gmail pass, 2026-09-23: ~10k threads,
  1 P0/11 P1/5 P2). Blocked on William re-authorising the Gmail connector with the modify scope.
- **M13 JARVIS Voice**: slices M13.1-M13.7 built (hologram window, speech, desktop control by rule
  and by planner, action recording/replay, tray icon, the WebGL2 globe, every control by voice).
  **None of it has been tried with a real microphone or camera** — every entry since 2026-09-24
  repeats this. M13.8 (fine-tuned voice) begun, not applied/heard. M13.9 (scroll, code diffs,
  model textures, session picker) not started.
- **Known issues (docs/06 "Known issues and requested overhauls")**: most of 1-24 are fixed as of
  2026-10-29 (latest: item 19, a `watchBoard`/chokidar race that failed CI intermittently since
  2026-09-26, root-caused and fixed 2026-10-29). Open: rotating component art for real (item 1),
  fewer default fields + search in the node editor (item 2), more fonts (item 3), cross-machine
  usage ledger (item 5), two unused exports still William's call (item 18), a few renderer reads
  with no failure path (item 23).
- **M14 Console (docs/12-CONSOLE.md)**: built — the window that opens at launch, every agent as a
  tab in a terminal SkynetOS owns. First real launch 2026-12-01 15:38: a genuine `claude.exe
  --resume ... --add-dir C:\ --settings ...` session started by the console with per-launch hook
  settings, and it ran tools. One bug already fixed same day: a start-up question could open over
  the window William was using (`questionOwner` fix, needs a SkynetOS restart to reach him). Whether
  a line typed into the console's own prompt box actually reached the session, and whether the
  screen reader/waiting-mark/lights followed correctly, is still unconfirmed — **ask William what
  he saw that day.**
- **Gesture + Workbench (docs/13-GESTURE.md, docs/14-WORKBENCH.md)**: two build waves (wave 2, wave
  3 — eight William-approved features: "since you left" summaries, agent orbs with hallmarks, a
  waiting mark, the map/lens/thread/eight stations, the ring, deeds, wrist ticks) built, attacked
  twice by independent reviewers, fixed, and **merged into `main` 2026-12-01** on William's standing
  permission to commit/merge/push (never force). `npm run verify`: 262 test files, 5,875 tests
  passing. **None of it has met a real Claude Code session or a real hand yet** — the smoke run
  (`npm run smoke:console`), a by-hand console pass, a gesture recording, and first live hands
  "inside the Workbench only" (switch on, do NOT arm) are all still William's first-things-to-do, in
  that order, before ever arming the desktop. Full detail, including five ways reviewers broke "only
  William answers a session's question" (all reproduced-and-closed except one unmeasured
  millisecond-timing edge) and the long list of open design calls: `handoff.md`'s 2026-11-29→12-01
  session block — read it directly, don't rely on a summary.
- **StreamTools** (separate repo, `C:/dev/StreamTools`, not part of the SkynetOS codebase itself)
  had its first build and first live Stream-mode switch 2026-12-01 under this same session; see
  `codex/projects/streamtools.md`. Also that day: a C: free-space survey (12.5 GB junk, ~92 GB
  movable to Z:, ~45 GB VoiceStudio/OmniVoice) with William's verbal permission to delete/move
  "later tonight at like midnight if you are active then" — not yet run as of this pass, and that
  permission is time-boxed to that session, not standing.

## Away mode (JARVIS Prime, PLAN level) — standing state as of 2026-12-02

Away mode itself works reliably — board/phantom/mailbox MCP tools responded normally this pass
(no mail, `history` empty, all eight boards unchanged). The phantom slates on `root` (4/4),
`financeos` (3/4), `scheduleos` (0/4) and `phantomos` (1/4, `ph_renderdeck`) are byte-identical to
every prior pass logged in docs/06-ROADMAP.md back through at least 2026-11-28 — this is another
confirmation, not a change. The open questions are still about *what* away mode should do, not
whether it runs:

- **Root board phantom ceiling (4/4), unticked since 2026-09-16/25 (plus `ph_jamcrammer` since
  2026-10-29), is the single most-repeated blocker in the roadmap log**, now confirmed unchanged
  across dozens of passes. It still blocks board presence for BitRunners-Hub, AboveThem, WochIt,
  and every real repo found since (ComicCaster, GalacticImmersionMod, XRealMultiview,
  GoobEntertainmentSite, DollyGrip, StreamTools, StreamFX, among others) — far more than the
  four/five named the last time this line was rewritten. **Needs a decision from William**: free
  root slots by ticking/dismissing the standing four, or stand up a GoobOS/personal-tooling room so
  these stop competing for one four-slot board.
- **Machine-identity question, open since 2026-10-29, still unresolved** — no marker file or
  machine id exists yet for a pass to tell which of William's machines it's running on.
- **A stale StackAssembler checkout may still exist on the laptop** after its 2026-10-26 retirement
  on the desktop — flagged repeatedly, never confirmed deleted (away-mode writes are codex-only, so
  this is William's or Hands' call).

## Next

In priority order, by leverage. Items 1-6 are each a single sitting at the keyboard; nothing here
is agent work waiting on a pass.

1. **William: the Console/Workbench first-things list, in order** (`handoff.md`'s 2026-11-29→12-01
   block, step 1-6): `npm run smoke:console`, a by-hand console pass, a gesture recording, first
   live hands inside the Workbench only (switch on, do NOT arm), sound previews, and only then ARM
   the desktop. Two full build waves are merged into `main` and verified by tests but have never met
   a real Claude Code session or a real hand — this is the highest-built/lowest-verified thing in
   the program right now, ahead of JARVIS Voice.
2. **William: decide the root phantom ceiling.** Tick or dismiss the four standing phantoms
   (`ph_bitrunners`, `ph_story_universe_map`, `ph_jarvis_voice`, `ph_jamcrammer`) or ask for a
   GoobOS/LifeOS-style room — whichever, it unblocks a long and growing queue of real repos' board
   presence at once.
3. **William: decide the machine-identity question** above, so away-mode passes stop re-finding the
   same "missing" repos as a coverage gap every time they land on a different machine.
4. **William: FinanceOS's real numbers.** Copy `private/finance/ledger.template.json` to
   `ledger.json` (still does not exist, re-confirmed this pass), fill it in, run `npm run
   finance:report`. This has been the one blocker on M11 for over two months.
5. **William: the first JARVIS Voice session with a real microphone.** Seven milestone slices
   (M13.1-M13.7) are built and none has been heard.
6. **William: run `npm run pack` from an ordinary (non-elevated) terminal on a day that isn't a
   stream**, to get a first packaged build since 2026-09-21 with the now-fixed installer manifest
   (speech server + gesture daemon included); then install and pin it.
7. **William: re-authorise the Gmail connector with the modify scope** (docs/10 step 8) to unblock
   M12's labelling plan; then forward other inboxes in.
8. **Agent work, not William's**: the supervision loop over live sessions (M8's one open piece),
   M13.9 (scroll/diffs/textures/session picker), the Known-issues items still open (1, 2, 3, 5, 18,
   23 above), and the long "known and left open" list at the end of the 2026-11-29→12-01 handoff
   block — each a real slice of work, none urgent, all queued behind the decisions above.

## Landmines

See `handoff.md`'s own "Landmines" section — it changes every session; read it fresh rather than
trusting a summary here. Known stable ones from docs/06 and repeated away-mode findings:
`%SKYNET%`-prefixed paths, replace-on-launch needing one restart, parallel-agent board-file races,
the public-repo boundary on DirtyPlush/FACE-BOOT/mailbox, and the chokidar-ready race fixed
2026-10-29 (`watchBoard` now resolves on chokidar's `ready` event, bounded 2s).
