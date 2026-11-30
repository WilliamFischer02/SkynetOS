---
updated: 2026-10-29
status: ACTIVE — M0-M4 done, M5-M8 mostly done (supervision loop over live sessions still open), M9 Remote built off-by-default, M10 installer built-unrun, M11 FinanceOS built no real numbers yet, M12 Mail designed/surveyed only, M13 JARVIS Voice slices 1-7 built through M13.7, M13.8/M13.9 open — almost everything past M4 is "built, unseen on William's screen." Rewritten by an away-mode pass: the prior version (dated 2026-09-27) had drifted five weeks behind docs/06-ROADMAP.md, which is current and authoritative. This file now tracks state only and points there for detail.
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

## Away mode (JARVIS Prime, PLAN level) — standing state as of 2026-10-29

Away mode itself works reliably now — board/phantom/mailbox MCP tools have responded on every
pass since 2026-09-15, a long improvement over the 2026-09-12/13 passes that found the program not
running at all. The open questions left are about *what* away mode should do, not whether it runs:

- **Root board phantom ceiling (4/4), unticked since 2026-09-16/25, is the single most-repeated
  blocker in the roadmap log.** It has blocked board presence for BitRunners (2026-09-15) and, as
  real repos kept surfacing, Story Universe Map, AboveThem (2026-10-21), WochIt (2026-10-26), and
  now BitRunners-Hub (2026-10-29) — five real active repos competing for recommendations on a
  four-slot board, with JamCrammer the only one of six to actually get a slot (2026-10-29, into the
  one opened by StackAssembler's retirement). **Needs a decision from William**: free root slots by
  ticking/dismissing the standing four, or stand up a GoobOS-style room so these stop competing for
  coverage-only recommendations.
- **Machine divergence, found 2026-10-29, unresolved.** A plain listing of `C:/dev` on this pass's
  machine turned up only 19 entries, missing more than a dozen repos the codex describes as real
  and active (AboveThem, WochIt, MagicTrainer, AE-Phantom_Suite, DollyGrip, Goobtropolis-configs,
  StatPopperLIVE, Just1Nudge, TimeServed, story-universe-map, wfp-site-ops, goobtab, plus several
  infra repos) — inferred to be William's laptop rather than the desktop most of the codex
  describes, based on same-day laptop-specific fixes in JamCrammer's own handoff. Not confirmed
  directly: no machine-identifying file was read. **Needs a decision from William**: a marker file,
  a machine id SkynetOS itself tracks, or some other way for a future away-mode pass to tell which
  machine it is on before treating a missing repo as deleted rather than just not-cloned-here.
- **A stale StackAssembler checkout may exist on this (laptop) machine** after its 2026-10-26
  retirement on the desktop — flagged, not deleted (away-mode writes are codex-only).

## Next

In priority order, by leverage. Items 1-5 are each a single sitting at the keyboard; nothing here
is agent work waiting on a pass.

1. **William: decide the root phantom ceiling.** Tick or dismiss the four standing phantoms
   (`ph_bitrunners`, `ph_story_universe_map`, `ph_jarvis_voice`, `ph_jamcrammer`) or ask for a
   GoobOS/LifeOS-style room — whichever, it unblocks five real repos' board presence at once.
2. **William: decide the machine-identity question** above, so away-mode passes stop re-finding
   the same "missing" repos as a coverage gap every time they land on a different machine.
3. **William: FinanceOS's real numbers.** Copy `private/finance/ledger.template.json` to
   `ledger.json`, fill it in, run `npm run finance:report`. This has been the one blocker on M11
   for a month and the weekly review (T1) runs against nothing every Sunday until it's done.
4. **William: the first JARVIS Voice session with a real microphone.** Press VOICE, say "Jarvis,
   hello." Seven milestone slices (M13.1-M13.7) are built and none has been heard. This is the
   highest-built/lowest-verified ratio of anything in the program.
5. **William: install and pin the packaged exe** (`release/SkynetOS-0.1.0-x64.exe`), then try one
   update cycle — M10's entire remaining gap is William clicking through it once.
6. **William: re-authorise the Gmail connector with the modify scope** (docs/10 step 8) to unblock
   M12's labelling plan; then forward other inboxes in.
7. **Agent work, not William's**: the supervision loop over live sessions (M8's one open piece),
   M13.9 (scroll/diffs/textures/session picker), and the Known-issues items still open (1, 2, 3, 5,
   18, 23 above) — each is a real slice of work, none urgent, all queued behind the decisions above.

## Landmines

See `handoff.md`'s own "Landmines" section — it changes every session; read it fresh rather than
trusting a summary here. Known stable ones from docs/06 and repeated away-mode findings:
`%SKYNET%`-prefixed paths, replace-on-launch needing one restart, parallel-agent board-file races,
the public-repo boundary on DirtyPlush/FACE-BOOT/mailbox, and the chokidar-ready race fixed
2026-10-29 (`watchBoard` now resolves on chokidar's `ready` event, bounded 2s).
