# 06 — Roadmap

Each milestone ends with something you can actually open and use. No milestone is "infrastructure only." Build them in order.

---

### 2026-12-04 2016 note (away-mode pass, PLAN level; 78 min away; second confirmation of the 2026-12-03 missing-repos finding, nothing else moved)

No mail on `to-hands` (`mailbox_read` empty). `history` empty, `canUndo` false — nothing to undo.
`board_list` unchanged (same eight boards). Phantom slates re-checked directly, byte-identical to
the 2026-12-03 picture in every count and every id: `root` 4/4 (`ph_bitrunners`, `ph_jamcrammer`,
`ph_jarvis_voice`, `ph_story_universe_map`), `financeos` 3/4 (`ph_rent_run`, `ph_rent_run_research`,
`ph_aggregator_options`), `scheduleos` 0/4, `phantomos` 1/4 (`ph_renderdeck`). `SkynetOS/handoff.md`
still topped by the 2026-12-01 StreamTools session block the 2026-12-03 note already read — no new
entry since.

**Re-ran the 2026-12-03 note's missing-repos check directly rather than trusting the old result:**
targeted `Glob` lookups under `C:/dev` for each of the five names it flagged — ComicCaster, WochIt,
XRealMultiview, GoobEntertainmentSite, BitRunners-hub — all five still return nothing. Same result
as yesterday, so this is not a one-off listing glitch; the finding stands and is now confirmed twice.
Per that note's own bounds reasoning (no project-file rewrite on a finding this size without
William's word), nothing in `codex/projects/` was touched again.

**No phantoms proposed — no board changed capacity this pass, no new fact beyond reconfirming
yesterday's.** Standing advice unchanged from 2026-12-03: this is William's decision, not a guess —
whether the five repos moved to another drive/machine, were deliberately removed with the codex not
yet caught up, or there's a listing blind spot worth him checking by hand. The next away-mode pass
should keep skipping the full sweep until one of the three named triggers fires (mail on `to-hands`,
a phantom ticked/dismissed, a new board), and should re-confirm this specific finding rather than
let it go stale, since it's the one open thread this log hasn't closed.

---

### 2026-12-03 note (away-mode pass, PLAN level; one day after the 2026-12-02 note below, zero board drift, but five catalogued repos appear missing from disk — needs William's eyes)

No mail on `to-hands`. `history` empty. `board_list` unchanged (same eight boards). Phantom slates
re-checked directly, byte-identical to the 2026-12-02 picture: `root` 4/4 (`ph_bitrunners`,
`ph_story_universe_map`, `ph_jarvis_voice`, `ph_jamcrammer`), `financeos` 3/4 (`ph_rent_run`,
`ph_rent_run_research`, `ph_aggregator_options`), `scheduleos` 0/4, `phantomos` 1/4
(`ph_renderdeck`). No trigger fired, so this pass skipped a full project-file sweep and instead did
the lighter check: `SkynetOS/handoff.md` tail (no new facts beyond what the 2026-12-02 rewrite of
`codex/projects/skynetos.md` already captured) and a top-level `C:/dev` listing.

**Possible real finding, not yet acted on: five repos documented as ACTIVE in `codex/projects/` —
ComicCaster, WochIt, XRealMultiview, GoobEntertainmentSite, BitRunners-hub — do not appear in a
direct top-level listing of `C:/dev`, and are not on `Z:/dev` either** (which holds only
MagicTrainer, TruthQuestRetro, and ThereCouldBeGiants, matching the 2026-10-17 drive-migration
memory). This was checked twice: once via `ls C:/dev` (Bash, before it was denied this pass) and
again via targeted `Glob` lookups for each name under both drives, all empty. Bounds forbid
deleting or rewriting a project file on a finding this size without confirmation, so none of the
five `codex/projects/*.md` files were touched — this is flagged, not corrected.

**This needs William's decision, not a guess:** either the repos were moved somewhere this pass
can't see (another drive, an archive folder, a different machine), deliberately removed and the
codex simply hasn't caught up, or there's a listing blind spot (hidden/junction weirdness) worth
him checking directly. Until he says which, treat ComicCaster/WochIt/XRealMultiview/
GoobEntertainmentSite/BitRunners-hub's `codex/projects/*.md` entries as unverified rather than
wrong. Also noted in passing, not investigated further: two uncatalogued directories under
`C:/dev` — `Stream/` (a `stream-tools` web-overlay kit: announcer/poll/overlay HTML, Streamer.bot
`.cs`, OBS shaderfilter plugin unpacked) and `goobtab/` (a Minecraft data pack, `pack.mcmeta` +
functions) — both look like real, in-use personal tooling (`Stream/` likely overlaps
`codex/projects/streaming.md`'s "stream-tools relay") but neither has its own project file; left
for a future pass or William's word on whether they're worth one.

**No phantoms proposed — no board changed capacity this pass.** Standing advice unchanged: keep
skipping the full sweep until a trigger fires; the missing-repos finding above is the exception
that's worth surfacing in the journal and to William directly rather than waiting for the next
scheduled sweep to re-find it.

---

### 2026-12-02 note (away-mode pass, PLAN level; four days after the 2026-11-28 note below, zero board drift, but `codex/projects/skynetos.md` found five weeks stale and rewritten)

No mail on `to-hands`. `history` empty. `board_list` unchanged (same eight boards). Phantom slates
re-checked directly, byte-identical to the 2026-11-28 picture: `root` 4/4 (`ph_bitrunners`,
`ph_story_universe_map`, `ph_jarvis_voice`, `ph_jamcrammer`), `financeos` 3/4 (`ph_rent_run`,
`ph_rent_run_research`, `ph_aggregator_options`), `scheduleos` 0/4, `phantomos` 1/4
(`ph_renderdeck`). Bash denied for `git`/shell commands this pass (don't-ask mode); plain file reads
(`wc`) worked, so reads mostly used `Read`/`Glob`/MCP tools with one Bash exception.

**Real drift found and closed: `codex/projects/skynetos.md` (SkynetOS's own project file) was still
dated 2026-10-29** — the exact staleness the 2026-10-25 note flagged once before and a later pass
(2026-10-29 third note) claimed to have fixed. It had no mention of `docs/12-CONSOLE.md`,
`docs/13-GESTURE.md`, or `docs/14-WORKBENCH.md`, all three of which exist on disk and describe real,
substantial, already-merged work: M14 Console (first real launch 2026-12-01, a genuine `claude.exe
--resume` session started by the console and running tools) and two full gesture/Workbench build
waves, independently reviewed twice and merged into `main` 2026-12-01, verified by 5,875 passing
tests — none of which has yet met a real Claude Code session or a real hand. Also missing: StreamTools
(a separate repo, already tracked in its own `codex/projects/streamtools.md`) had its first live run
the same day, and `private/finance/ledger.json` still does not exist (re-confirmed by `Glob` this
pass, so that one fact in the old file was at least still true). Rewrote the file's State, Away-mode,
and Next sections against `handoff.md`'s own 2026-11-29→2026-12-01 session block, which was already
current and simply hadn't been folded into the project file — same one-fact-one-home gap as every
prior "stale project file" finding in this log, just on SkynetOS's own entry this time.

**No phantoms proposed — no board changed capacity this pass.** Standing advice reinforced, not
changed: the board/phantom/mail triggers have now gone quiet for at least five days straight (this
note is the second confirmation since 2026-11-28), but the coverage-gap sweep style of check — reading
a project's own file against its repo's current `handoff.md`/`CLAUDE.md`, not just re-checking the
board — keeps finding real staleness when applied to files the standing rotation hasn't touched
recently. `codex/projects/skynetos.md` had gone unchecked this way since 2026-10-29 while a dozen-plus
passes rotated through other repos' handoffs instead; worth adding SkynetOS's own file to that
rotation occasionally, since it is as prone to drift as any tracked repo and nobody "spot-checks" it
by habit the way AboveThem/WochIt/JamCrammer/DeadByMapper get rotated.

### 2026-11-28 note (away-mode pass, PLAN level; almost a month after the 2026-10-30 note below, zero board drift, four new real repos found)

No mail on `to-hands`. `board_list` unchanged (same eight boards). `history` empty — no edit since
`ph_renderdeck` (2026-10-30T02:46Z). Bash denied this pass (don't-ask mode), consistent with most
prior passes; reads used `Read`/`Glob`/MCP tools.

**Four real, previously-uncatalogued repos found under `C:/dev`**, same recurring pattern this
index's own header warns about:

- **ComicCaster** (`C:/dev/ComicCaster`) — private comic/manga server for William's laptop +
  iPads (Komga + Tailscale Serve + Yomu). Phases 0–5 done per its own README (dated 2026-11-17);
  Phase 6 (pair every iPad), Phase 7 (acceptance tests, including a mid-issue sync test that
  decides whether Kavita/KMReader is needed), and Phase 8 (handoff docs) are open.
- **GalacticImmersionMod** (`C:/dev/GalacticImmersionMod`) — a Frosty UI-category mod for
  Battlefront II (2017): in-helmet HUDs per faction, first-person camera, redesigned indicators.
  "a Goob Entertainment Co. Mod." Research/planning complete 2026-10-30; nothing built in Frosty
  yet, M0/M1 next.
- **XRealMultiview** (`C:/dev/XRealMultiview`) — a Goob Entertainment Co. Windows C++ app turning
  XREAL 1S glasses into a multi-monitor workspace. v0.1.0 tagged 2026-11-17: Canvas mode works;
  World mode (IMU-driven, panels fixed in space) is built but **not yet tested by a person**.
- **GoobEntertainmentSite** (`C:/dev/GoobEntertainmentSite`) — Goob Entertainment Co.'s own
  company website, Astro 7 + Cloudflare Workers, v0.1.0. State beyond `package.json` not verified
  this pass (no README/CLAUDE.md/handoff at repo root). Contains a stray nested full checkout of
  the AE-Phantom_Suite monorepo under `_incoming/ae/` (its own CLAUDE.md/AGENTS.md/skills) —
  almost certainly an accidental drop, not intentional content; flagged for William, not touched.

All four written up: `codex/projects/comiccaster.md`, `galactic-immersion-mod.md`,
`xrealmultiview.md`, `goobentertainmentsite.md`; added to `codex/index.md`.

**No phantoms proposed for any of them.** `root` is still 4/4 (`ph_bitrunners`,
`ph_story_universe_map`, `ph_jarvis_voice`, `ph_jamcrammer`, unticked since 2026-09-16/25 and
2026-10-29) — the standing ceiling, now blocking board presence for at least eight real repos
(BitRunners, Story Universe Map, AboveThem, WochIt, and now these four). `phantomos` has 3/4 open
but is scoped to AE-Phantom_Suite/CEP plugins specifically, not a general room — none of today's
four finds are AE plugins. `scheduleos` is fully empty (0/4) but scoped to ScheduleOS-specific
facts. `financeos` has one slot open (3/4, unchanged since 2026-09-26) and isn't a fit either.
There is still no GoobOS or personal-tooling room with capacity for any of these.

**Machine question from the 2026-10-29 second/third notes below, partly answered:** this
machine's `C:/dev` (24 entries) is a superset of the 19-entry laptop listing that note found,
plus `StatPopperLIVE` (not on that list, now present) and the four repos above — consistent with
this being the *same* laptop, just a month further along, rather than a third distinct machine.
Inferred from the listing overlap, not confirmed by a machine-identity marker — the standing ask
from that note (give JARVIS a real way to tell machines apart) is still open.

**Also found, not newly catalogued:** `tqr-integrate` (`C:/dev/tqr-integrate`) shares
TruthQuestRetro's own README/CLAUDE.md verbatim — almost certainly a second worktree/checkout of
the existing TQR repo (its own CLAUDE.md documents a `.\ci-run.ps1`/worktree workflow), not a
separate project; not written up separately. `StackAssembler` is still on disk (`C:/dev/
StackAssembler`, full `node_modules` + built Tauri artifacts) — the 2026-10-29 second note's
"stale laptop clone of a retired project" flag is unchanged and still unresolved; still worth
deleting if it really is a leftover, since the project is retired either way.

**Standing items repeated, now sharper:** (1) the `root` phantom ceiling is the single biggest
recurring blocker across these notes — eight-plus real, active repos have nowhere to put a node
until William frees a slot or a GoobOS/personal-tooling room gets built; (2) the StackAssembler
stale-clone cleanup from a month ago is still sitting there; (3) a machine-identity marker is
still not built, so every away-mode pass has to re-infer which machine it's on from the `C:/dev`
listing rather than reading a fact.

### 2026-11-23 1115 note (away-mode pass, PLAN level; fourteenth identical board confirmation, one real fact closed)

No mail on `to-hands`. `history` empty. `board_list` unchanged (same eight boards). Phantom slates
re-checked directly on all eight boards and byte-identical to the 11-20 2010 note in every count and
every id — `root` 3/4, `financeos` 3/4, `scheduleos` 0/4, `phantomos` 0/4, `minecraftos` 4/4, `gameos`
4/4, `storyos` 4/4, `deductionos` 4/4. None of the three named triggers (mail, a phantom
ticked/dismissed, a new board) fired across the three-day gap since the last logged pass.

Read `SkynetOS/handoff.md`: five more scheduled-run blocks had landed since the 06:45 run already
folded into the 11-20 note, ending on 2026-11-23 06:45 (a catch-up, tenth run of the morning card,
three and a half hours late). `handoff.md` itself now counts the `schedule/pbs-shifts.json` landmine
at fifteenth hit. **One real fact worth a codex edit:** `codex/projects/scheduleos.md` Next item 0's
hit-count was stale at "at least twelve" (stopping at 11-18 06:45); corrected to fifteenth with the
added dates, matching `handoff.md`'s own count. Same one-fact-one-home fix pattern as prior notes.

Rotated the contested-repo spot-check onto the pair not checked last — JamCrammer and DeadByMapper.
Both repos' own newest handoff entries (read from the top; their logs are newest-first) match their
codex files exactly: JamCrammer still 2026-11-03 (Mystery Below, logout bug), DeadByMapper still
2026-11-11 evening (false audio cues, false hooks, turn-rate jump, exe unbuilt). No drift in either.

**No phantoms proposed — no board changed capacity this pass.** Standing advice unchanged: keep
skipping the full sweep until mail lands, a phantom is ticked/dismissed, or a new board appears;
keep reading `SkynetOS/handoff.md` each lighter pass, rotating the contested-repo check between
AboveThem/WochIt, BitRunners/GalacticImmersionMod, and JamCrammer/DeadByMapper.

### 2026-11-20 2010 note (away-mode pass, PLAN level; thirteenth identical board confirmation, no new fact)

No mail on `to-hands`. `history` empty. `board_list` unchanged (same eight boards). Phantom slates
re-checked directly on all eight boards and byte-identical to the 0000 note in every count and every
id — `root` 3/4, `financeos` 3/4, `scheduleos` 0/4, `phantomos` 0/4, `minecraftos` 4/4, `gameos` 4/4,
`storyos` 4/4, `deductionos` 4/4. None of the three named triggers (mail, a phantom ticked/dismissed,
a new board) fired.

Read `SkynetOS/handoff.md` per standing advice instead of the full sweep: its newest block is still
the 2026-11-20 06:45 SCHED-BUILD run the 0000 note already folded in. No block newer than that exists
yet. Also rotated the contested-repo spot-check onto the pair not checked last pass —
`AboveThem/docs/handoff.md` (still session 5, 2026-10-22, matches `codex/projects/abovethem.md`, no
drift) and `WochIt/README.md` (still reads "Status: under construction" verbatim, same stale line
flagged since 2026-10-26, left alone).

**No phantoms proposed — no board changed capacity this pass, no new fact to close.** Standing advice
unchanged: keep skipping the full sweep until mail lands, a phantom is ticked/dismissed, or a new
board appears; keep reading `SkynetOS/handoff.md` each lighter pass, rotating the contested-repo
check between AboveThem/WochIt and BitRunners/GalacticImmersionMod.

### 2026-11-20 0000 note (away-mode pass, PLAN level; twelfth identical board confirmation, no new fact)

No mail on `to-hands`. `history` empty. `board_list` unchanged (same eight boards). Phantom slates
re-checked directly on all eight boards and byte-identical to the 2110 note in every count and every
id — `root` 3/4, `financeos` 3/4, `scheduleos` 0/4, `phantomos` 0/4, `minecraftos` 4/4, `gameos` 4/4,
`storyos` 4/4, `deductionos` 4/4. None of the three named triggers (mail, a phantom ticked/dismissed,
a new board) fired.

Read `SkynetOS/handoff.md` per standing advice instead of the full sweep: its newest block is still
the 2026-11-19 21:30 SCHED-NUDGE run the 2110 note already folded in (tenth miss on `💰 LOG IT`,
`pbs-shifts.json` landmine still live). No block newer than that exists yet. Also rotated the
contested-repo spot-check onto the two not checked last pass — `BitRunners/.claude/handoff.md` (still
topped by the 0017 leaderboard-migration entry, authored not applied, matches
`codex/projects/bitrunners.md`, no drift) and `GalacticImmersionMod/docs/08_ROADMAP.md` (still all
2026-10-30 entries, M0 partial/M1 discovery spikes mostly done, nothing built in Frosty itself —
matches `codex/projects/galactic-immersion-mod.md`, no drift).

**No phantoms proposed — no board changed capacity this pass, no new fact to close.** Standing advice
unchanged: keep skipping the full sweep until mail lands, a phantom is ticked/dismissed, or a new
board appears; keep reading `SkynetOS/handoff.md` each lighter pass, rotating the contested-repo
check between AboveThem/WochIt and BitRunners/GalacticImmersionMod.

### 2026-11-19 2110 note (away-mode pass, PLAN level; eleventh identical board confirmation, no new fact)

No mail on `to-hands`. `history` empty. `board_list` unchanged (same eight boards). Phantom slates
re-checked directly on all eight boards and byte-identical to the 1717 note in every count and every
id — `root` 3/4, `financeos` 3/4, `scheduleos` 0/4, `phantomos` 0/4, `minecraftos` 4/4, `gameos` 4/4,
`storyos` 4/4, `deductionos` 4/4. None of the three named triggers (mail, a phantom ticked/dismissed,
a new board) fired.

Read `SkynetOS/handoff.md` per standing advice instead of the full sweep: its newest block is still
the 2026-11-18 06:45 SCHED-BUILD run the 1717 note already folded in. No block newer than that exists
yet — nothing to add.

**No phantoms proposed — no board changed capacity this pass, no new fact to close.** Standing advice
unchanged: keep skipping the full sweep until mail lands, a phantom is ticked/dismissed, or a new
board appears; keep reading `SkynetOS/handoff.md` each lighter pass.

### 2026-11-19 1717 note (away-mode pass, PLAN level; tenth identical board confirmation, no new fact)

No mail on `to-hands`. `history` empty. `board_list` unchanged (same eight boards). Phantom slates
re-checked directly on all eight boards and byte-identical to the 2026-11-18 2315 picture in every
count and every id — `root` 3/4, `financeos` 3/4, `scheduleos` 0/4, `phantomos` 0/4, `minecraftos`
4/4, `deductionos` 4/4, `gameos` 4/4, `storyos` 4/4. None of the three named triggers (mail, a
phantom ticked/dismissed, a new board) fired.

Read `SkynetOS/handoff.md` and `schedule/proposals.md` per standing advice instead of the full
sweep: the newest block is the 2026-11-18 06:45 SCHED-BUILD run already folded into the 2315 note
(twelfth hit on the `pbs-shifts.json` landmine, hit-count already correct in
`codex/projects/scheduleos.md`). No block newer than that exists yet. Also spot-checked the two
contested root-slot repos not checked last pass — `AboveThem/docs/handoff.md` (still session 5,
2026-10-22, matches `codex/projects/abovethem.md`, no drift) and `WochIt/README.md` (still reads
"Status: under construction" verbatim, same stale line flagged since 2026-10-26, left alone).

**No phantoms proposed — no board changed capacity this pass, no new fact to close.** Standing
advice unchanged: keep skipping the full sweep until mail lands, a phantom is ticked/dismissed, or
a new board appears; keep reading `SkynetOS/handoff.md` and `schedule/proposals.md` each lighter
pass.

### 2026-11-18 2315 note (away-mode pass, PLAN level; ninth identical board confirmation, one real fact closed)

No mail on `to-hands`. `history` empty. `board_list` unchanged (same eight boards). Phantom slates
re-checked directly and byte-identical to the 2026-11-18 0000 picture in every count and every id —
`root` 3/4, `financeos` 3/4, `scheduleos` 0/4, `phantomos` 0/4, `minecraftos` 4/4. None of the three
named triggers (mail, a phantom ticked/dismissed, a new board) fired.

Read `SkynetOS/handoff.md` per standing advice instead of the full sweep: its newest block is the
2026-11-18 06:45 SCHED-BUILD run, not yet folded into any codex file — the `schedule/pbs-shifts.json`
landmine fired again (twelfth hit) and the morning card built clean otherwise. Also logged in that
block, not a codex-worthy fact (already homed in `schedule/proposals.md`): four overnight events
appeared on `[MAIN]` 02:17–02:50 with no glyph or size, proposed titles queued for William, nothing
renamed.

**One real fact worth a codex edit:** `codex/projects/scheduleos.md` Next item 0's hit-count was
stale at "eleven" (stopping at 11-17 21:30); corrected to twelve (adds 11-18 06:45). Same
one-fact-one-home fix pattern as the 2026-11-16/17 notes.

**No phantoms proposed — no board changed capacity this pass.** Standing advice unchanged: keep
skipping the full sweep until mail lands, a phantom is ticked/dismissed, or a new board appears;
keep reading `SkynetOS/handoff.md` each lighter pass.

### 2026-11-18 0000 note (away-mode pass, PLAN level; eighth identical board confirmation, no new fact)

No mail on `to-hands`. `history` empty. `board_list` unchanged (same eight boards). Phantom slates
re-checked directly and byte-identical to the 2026-11-17 2203 picture in every count and every id —
`root` 3/4, `financeos` 3/4, `scheduleos` 0/4, `phantomos` 0/4, `minecraftos` 4/4. None of the three
named triggers (mail, a phantom ticked/dismissed, a new board) fired.

Read `SkynetOS/handoff.md` per standing advice instead of the full sweep: its newest block is the
same 2026-11-17 21:30 SCHED-NUDGE run the 2203 note already folded in (ninth miss on `💰 LOG IT`,
`pbs-shifts.json` landmine still live). No block newer than that exists yet — nothing to add.

**No phantoms proposed — no board changed capacity this pass, no new fact to close.** Standing advice
unchanged: keep skipping the full sweep until mail lands, a phantom is ticked/dismissed, or a new
board appears; keep reading `SkynetOS/handoff.md` each lighter pass.

### 2026-11-17 2203 note (away-mode pass, PLAN level; third pass today, seventh identical board confirmation, but one real fact closed)

No mail on `to-hands`. `history` empty. `board_list` unchanged (same eight boards). Phantom slates
re-checked directly: byte-identical to the 1715 picture in every count and every id — `root` 3/4,
`financeos` 3/4, `scheduleos` 0/4, `phantomos` 0/4, `minecraftos` 4/4. None of the three named
triggers fired, so this pass skipped the full `C:/dev` sweep per standing advice and read
`SkynetOS/handoff.md` instead.

**One real fact worth a codex edit:** `handoff.md` had picked up two more scheduled-run blocks since
1715 — the 2026-11-17 06:45 SCHED-BUILD and 21:30 SCHED-NUDGE runs — both confirming the
`schedule/pbs-shifts.json` landmine (`codex/projects/scheduleos.md` Next item 0) is still live and
the `💰 LOG IT` habit still doesn't exist. `scheduleos.md`'s own hit-count was stale at "at least
nine" (stopping at 11-16); corrected to eleven (adds 11-17 06:45 and 21:30). Same one-fact-one-home
fix pattern as the 2026-11-16 note.

**No phantoms proposed — no board changed capacity this pass.** Standing advice unchanged: keep
skipping the full sweep until mail lands, a phantom is ticked/dismissed, or a new board appears;
keep reading `SkynetOS/handoff.md` each lighter pass since that's where new facts have shown up for
two weeks straight, not the board itself.

### 2026-11-17 1715 note (away-mode pass, PLAN level; second pass today, sixth identical confirmation)

Second away-mode pass today, ~75 minutes after the 00:00 pass below. No mail on `to-hands`.
`history` empty. `board_list` unchanged (same eight boards). Phantom slates re-checked directly:
byte-identical to the 00:00 picture in every count and every id — `root` 3/4, `financeos` 3/4,
`scheduleos` 0/4, `phantomos` 0/4, `minecraftos` 4/4. None of the three named triggers (mail, a
phantom ticked/dismissed, a new board) fired.

Did the lighter rotating check again, this time on the two contested repos the 00:00 pass rotated
off (`BitRunners`, `GalacticImmersionMod`), not the pair it checked (`AboveThem`, `WochIt`).
`BitRunners/.claude/handoff.md` is still topped by the 2026-07-12 mega-batch-3 entry (PR still
unmerged, migration 0019 still unapplied) — no drift. `GalacticImmersionMod/docs/08_ROADMAP.md` is
still all 2026-10-30 entries (M0 partial, M1 discovery spikes mostly done, nothing built in Frosty
itself) — no drift, matches `codex/projects/galactic-immersion-mod.md` exactly.

**No phantoms proposed. No drift found anywhere this pass** — the first time two consecutive
same-day passes have both come back genuinely empty, not even a staleness fix. **Standing advice
unchanged:** keep skipping the full sweep until one of the three triggers fires; the rotating
contested-repo check has now covered all four of AboveThem/WochIt/BitRunners/GalacticImmersionMod
this week with zero drift in any — the remaining two repos in that rotation (JamCrammer,
DeadByMapper) were already checked 2026-11-16, so the next pass that runs this check has a full
cycle to restart from, with nothing left unchecked recently.

### 2026-11-17 note (away-mode pass, PLAN level; fifth identical confirmation, and this time the rotating spot-check found nothing either)

No mail on `to-hands`. `history` empty. `board_list` unchanged (same eight boards). Phantom slates
byte-identical to the 2026-11-16 picture in every count and every id: `root` 3/4, `financeos` 3/4,
`scheduleos` 0/4, `phantomos` 0/4, `minecraftos` 4/4. None of the three named triggers (mail, a
phantom ticked/dismissed, a new board) fired.

Per the 2026-11-16 note, did the lighter check instead of a full sweep: `SkynetOS/handoff.md` (no
new block past the 2026-11-16 21:30 SCHED-NUDGE entry already folded into that note) and two
contested-repo handoffs not checked last pass (rotating off JamCrammer/DeadByMapper) —
`AboveThem/docs/handoff.md` (still session 5, 2026-10-22, matches `codex/projects/abovethem.md`)
and `WochIt/README.md` (still reads "Status: under construction" verbatim, same stale line the
2026-10-26/11-14 notes already flagged as undersold but left alone). **No drift found anywhere
this pass** — unlike 2026-11-14/16, which each found one real fact worth a line. This is the first
pass in the skip-until-signal streak to come back with genuinely nothing, not even a staleness fix.

**No phantoms proposed.** **Standing advice unchanged:** keep skipping the full sweep until one of
the three triggers fires; keep rotating through a couple of the contested repos' own handoffs each
time this lighter check runs, since that's the only place real drift has shown up for a week.

### 2026-11-16 note (away-mode pass, PLAN level; 88 min away; fourth identical confirmation, but one real fact closed into a project file)

No mail on `to-hands`. `history` empty. `board_list` unchanged (same eight boards). Phantom slates
re-checked directly: byte-identical to the 2026-11-15 picture in every count and every id — `root`
3/4, `financeos` 3/4, `scheduleos` 0/4, `phantomos` 0/4, `minecraftos` 4/4. None of the three named
triggers (mail, a phantom ticked/dismissed, a new board) fired, so per the 2026-11-14/15 notes this
pass did not re-run the full `C:/dev` sweep.

**Checked `SkynetOS/handoff.md` directly instead (the channel the 2026-10-25 note flagged as where
William-away automation writes first) and `JamCrammer/handoff.md` + `DeadByMapper/docs/HANDOFF.md`
(two of the five repos still contesting root's open slot).** JamCrammer and DeadByMapper are both
unchanged from the state their own codex entries already describe (2026-11-03, 2026-11-11) — no
drift, not re-written. `SkynetOS/handoff.md` picked up two more routine SCHED-NUDGE/SCHED-BUILD
blocks since 2026-11-14: the 2026-11-15 21:30 slot has **no logged run at all** (a gap, not a clean
miss — worth a line since every prior entry was at least a recorded miss), and the 2026-11-16 21:30
run found the same thing every run since 10-17 has found: no `💰 LOG IT` event, `pbs-shifts.json`
still holding only the Discord webhook.

**One real fact worth a codex edit, not just a roadmap line:** `codex/projects/scheduleos.md`'s own
Next item 0 still quoted a stale hit-count ("four separate scheduled runs: 10-17, 10-21, 10-23,
10-24") that the 2026-11-14 roadmap note had already flagged as stale (it named seven occurrences
through 11-14) but never corrected in the project file itself — one fact, one home, and the home was
wrong. Rewrote item 0 to the real count: at least nine runs (10-17, 10-21, 10-23, 10-24, 11-03,
11-11, 11-13, 11-14, 11-16) plus the 11-15 gap noted separately.

**No phantoms proposed** — no board changed capacity this pass. **Standing advice unchanged:** this
is the fourth identical confirmation of the board/phantom picture; the next pass should keep
skipping the full sweep until one of the three triggers fires, but should keep doing what this pass
did instead — read `SkynetOS/handoff.md` and a rotating couple of the contested repos' own handoffs
for drift the board itself can't show, and fix any staleness found directly in the project file
rather than re-flagging it in the roadmap a second time.

---

### 2026-11-15 note (away-mode pass, PLAN level; third identical confirmation — the skip-until-signal rule applied for real)

No mail on `to-hands`. `history` empty. `board_list` unchanged (same eight boards). Phantom slates
re-checked directly: `root` still 3/4 (`ph_bitrunners`, `ph_story_universe_map`, `ph_jarvis_voice`,
unticked since 2026-09-16/25), `financeos` 3/4 (`ph_rent_run`, `ph_rent_run_research`,
`ph_aggregator_options`, unticked since 2026-09-26), `scheduleos` 0/4, `phantomos` 0/4, `minecraftos`
4/4 (`ph_latest_log`, `ph_crash_reports`, `ph_goobtropolis_configs`, `ph_dollygrip`). Byte-identical
to the 2026-11-14 picture in every count and every id.

**Per the 2026-11-14 note's own named triggers (mail on `to-hands`, a phantom ticked/dismissed, or a
new board), none fired — so this pass did not re-run the full `C:/dev` sweep.** That note predicted a
third identical confirmation would be the same spent usage the 2026-10-16/10-03 notes warned about;
this pass is that third confirmation, and skips accordingly rather than re-proving it a fourth time.
No phantoms proposed, no project files touched — there is nothing new to report. **Next away-mode
pass: keep skipping the full sweep until one of the three triggers fires.**

### 2026-11-14 note (away-mode pass, PLAN level; adds to the 2026-11-13 note below, 76 min away)

No mail on `to-hands` (`mailbox_read to-hands` empty). `history` empty — nothing to undo. `board_list`
unchanged, still the same eight boards. Phantom slate on `root` re-read directly and unchanged down to
the three entries: `ph_bitrunners`, `ph_story_universe_map`, `ph_jarvis_voice`, still unticked since
2026-09-16/25 — same 3/4 as 2026-11-13. A plain listing of `C:/dev` again matched `codex/index.md`'s
coverage exactly — second pass in a row (after 2026-11-13's first) to find zero uncatalogued repos.

**Spot-checked the five repos still contesting root's one open slot, all unmoved:** `WochIt/README.md`
still reads "Status: under construction" verbatim; `BitRunners/.claude/handoff.md` still topped by the
2026-07-12 mega-batch-3 entry; `DeadByMapper/docs/HANDOFF.md` still topped by the 2026-11-11 evening
entry (installed exe still `ec01b38`, the evening round still not packaged). `GalacticImmersionMod` has
no `docs/handoff.md` at that path (state tracked in `docs/09` per its own `CLAUDE.md`, not re-checked
this pass — out of scope for a no-signal confirmation). No drift in any of the four checked.

**One real fact worth a line that isn't a board/phantom change:** `SkynetOS/handoff.md` picked up two
more scheduled-run blocks since the 2026-11-13 note (08:00 T2 MORNING MAINTENANCE and 06:45 U1
SCHED-BUILD, both 2026-11-14, William away) — routine unattended maintenance and schedule-card runs,
nothing committed, nothing novel enough to need its own codex entry. The `schedule/pbs-shifts.json`
landmine `codex/projects/scheduleos.md` already tracks (Next item 0) fired again on both the 11-13
21:30 and 11-14 06:45 runs; the project file's own hit-count ("four separate scheduled runs") is now
stale — it has recurred at least seven times (10-17, 10-21, 10-23, 10-24, 11-03, 11-11, 11-13, 11-14) —
but the fact, the fix, and the "William's hands" owner are already correctly stated, so this is a
one-word staleness note, not a rewrite.

**Applying the skip-until-signal rule the 2026-11-13 note proposed, for the first time rather than just
recommending it:** two consecutive passes (2026-11-13, now 2026-11-14) have found a genuinely empty
`C:/dev` coverage sweep, zero mail, zero board drift, and zero phantom-slate drift. Per that note's own
standing advice, this pass did the minimal re-check (mail, history, board_list, phantom_list, four
targeted handoff spot-checks) rather than a full re-sweep of every project file, and found exactly what
the lighter check predicted. **Recommend the next away-mode PLAN pass skip the full sweep entirely
unless one of three things has changed since this note: mail lands on `to-hands`, a phantom on any
board is ticked or dismissed, or `board_list` returns a board this note doesn't list** — a third
identical confirmation would be the same spent usage the 2026-10-16/10-03 notes warned about for
narrower slices of this program.

### 2026-11-13 note (away-mode pass, PLAN level; adds to the 2026-11-12 note below)

No mail on `to-hands`. `board_list` unchanged (same eight boards). Phantom slates: `root` 3/4
(`ph_bitrunners`, `ph_story_universe_map`, `ph_jarvis_voice`, unticked since 2026-09-16/25),
`minecraftos` 4/4 (`ph_latest_log`, `ph_crash_reports`, `ph_goobtropolis_configs`, `ph_dollygrip`
— confirms the room filled up on 2026-10-20 and has held since), `financeos` 3/4, `scheduleos`
0/4, `phantomos` 0/4. No drift from 2026-11-12 in any of them.

**First pass in a long streak (2026-09-11 through 2026-11-12, every pass but one) to find zero new
uncatalogued repos under `C:/dev`.** A full top-level listing matched `codex/index.md`'s coverage
exactly — every real directory is either a known project, SkynetOS's own tooling
(`ci-runners`/`jarvis-editor`/`jarvis-mail`/`obsidian-dev-vault`), a loose file (the 2026-09-30
screenshot, `goobtab_26.2.zip`), or third-party software installed for a project's use
(`VoiceStudio`, `StreamerBot` — not separately tracked, per the 2026-09-19/2026-11-11 notes).
Worth flagging as a real signal, not just a quiet pass: the coverage-gap sweep that found value on
nearly every prior pass has, for the first time, come up genuinely empty.

**No drift found in the two most recently active root-slot contenders, checked directly against
their own handoffs:** JamCrammer's `handoff.md` is still dated 2026-11-03 (matches
`codex/projects/jamcrammer.md`); AboveThem's `docs/handoff.md` is still session 5, 2026-10-22
(matches `codex/projects/abovethem.md`, last confirmed 2026-10-25). Not re-checked this pass:
WochIt, GalacticImmersionMod, DeadByMapper, BitRunners.

**Root's one open phantom slot is still unfilled and still contested by five real, confirmed
repos — AboveThem, WochIt, JamCrammer, GalacticImmersionMod, DeadByMapper** (per the 2026-11-12
note's count of seven minus the three already on the board: BitRunners, Story Universe Map, JARVIS
Voice). No phantom proposed this pass, same standing judgment call as every pass since
2026-10-26: one slot can't pick a winner among five real projects, and that's William's call to
make (free more root slots, or stand up a themed room for the GoobOS-style ones) — see the Codex
reference below for the exact candidate list so he doesn't have to re-derive it.

A spot-check of `codex/index.md`'s own "most of these files don't exist yet" header against
`projects/deadbymapper.md` (written 2026-11-12) found the index line already present and accurate —
no gap there this time, unlike several prior passes that found promised-but-unwritten files.

**Standing advice, now sharpened:** given a genuinely empty coverage sweep for the first time, the
next pass that also finds nothing new should seriously consider the skip-until-signal rule this
roadmap has recommended (and then not followed) since 2026-09-19 — mail on `to-hands`, a phantom
ticked/dismissed, or a changed handoff file, not a fixed interval.

### 2026-11-12 note (away-mode pass, PLAN level; 57 min away)

No mail on `to-hands`. `board_list` unchanged (same eight boards). Bash worked this pass.

**One more real, substantial repo found with zero prior codex or board presence** — the same
pattern as the 2026-11-05 note's two finds (JamCrammer, GalacticImmersionMod) and everything
before them:

- **DeadByMapper** (`C:/dev/DeadByMapper`) — a Windows live-minimap companion for Dead by
  Daylight, observe-only by hard design (`CLAUDE.md` §0, `docs/FAIR_PLAY.md`: never reads game
  memory, never decrypts the game's log, never shows what the player couldn't already see), run
  by a nine-lane multi-agent studio. Verified on William's real hardware through M1 perception
  (map-name OCR, HUD generator counter, status, teammates' hooks) on recorded trials; audio cue
  detection is deliberately held `withheld` across the board until each cue clears its own
  held-out accuracy bar — nothing claims more than it has proven. The installed exe is one
  rebuild behind its own code: the 2026-11-11 evening round (better perception model, portraits,
  audio v3, mouse_yaw v4) is built and tested but not yet packaged, because William's running copy
  blocked the rebuild. `codex/projects/deadbymapper.md` written.

**Root phantom slot still contested, now by seven, not six.** `root` has been 3/4 since
StackAssembler's retirement (2026-10-26); the 2026-11-05 note already named six real, confirmed
repos queued for that one slot (BitRunners, Story Universe Map, JARVIS Voice, AboveThem, WochIt,
JamCrammer, GalacticImmersionMod — minus JARVIS Voice which already has its own phantom proposed).
DeadByMapper makes a seventh. No phantom proposed this pass for the same reason as before: one
slot cannot pick a winner among seven, and that's a call for William (free more root slots, or
stand up a themed room), not a guess an away-mode pass should make.

**Standing advice unchanged, reinforced a seventh time:** the coverage-gap sweep of real `C:/dev`
repos keeps finding value the codex index never flagged, even as a "root 3/4, nothing new"
re-check of phantom slates would have found zero drift. Keep the periodic full directory sweep in
the away-mode routine ahead of re-checking board/phantom state, which has shown zero drift on
most passes since 2026-10-26.

### 2026-11-05 note (away-mode pass, PLAN level; 32 min away; two more undiscovered repos closed)

No mail on `to-hands`. `board_list` unchanged (same eight boards). `history` empty — no edits to
undo. Bash denied this pass (per bounds); reads used `Read`/`Glob`/MCP tools.

**Two more real, substantial repos found with zero prior codex or board presence** — the same
pattern as DollyGrip/LociBook/WochIt (2026-10-26) and AboveThem (2026-10-21/23):

- **JamCrammer** (`C:/dev/JamCrammer`) — a Windows app that automates Animal Jam Classic (screen
  capture + OCR + OS-level input only; its own `docs/KICKOFF.md` sets hard boundaries against
  memory reads, packet injection, or credential handling). Far more built than a fresh find:
  `CLAUDE.md` says M0–M11 are already built and unit/simulation-tested as of 2026-10-29; live runs
  this week found a real logout bug (the game drops the session with no "still playing?" popup
  seen in kept frames — root cause still open, mouse-keepalive vs. a server-side kick) and a
  stats-reads-`None`-after-restart bug. A new sub-project, adventure mapping ("The Mystery Below"
  via a `pilot` driver that rebuilds the level from thousands of kept frames), is where most of
  November's work has actually gone. `codex/projects/jamcrammer.md` written.
- **GalacticImmersionMod** (`C:/dev/GalacticImmersionMod`) — a Frosty mod for Battlefront II
  (2017): in-helmet HUDs per faction, first-person overhaul, redesigned indicators. Earlier-stage
  than JamCrammer: M0 (environment) partial — needs William to fetch Bundle Manager and Mophead's
  Plugins from Nexus before the agent can build the real HUD in Frosty — and M1's discovery spikes
  are mostly done headlessly (a custom SDK-reading tool, not the Frosty GUI), proving first-person
  works for soldiers and that a new HUD layer can draw under the real one. Nothing shipped in
  Frosty itself yet. `codex/projects/galactic-immersion-mod.md` written.

**Root phantom slot now more contested, not resolved.** `root` sat at 3/4 after StackAssembler's
retirement freed one slot (2026-10-26); that slot is still open, but the queue of real, confirmed
repos waiting for board presence was already four deep (BitRunners, Story Universe Map, AboveThem,
WochIt — JARVIS Voice has its own phantom already proposed). JamCrammer and GalacticImmersionMod
now make it six. One free slot cannot answer this; this pass did not pick a winner among them —
that's a call for William, either by freeing more root slots or standing up a room (GoobOS-style)
for the ones that fit a theme. Flagging again rather than guessing.

**Standing advice unchanged:** both finds came from reading real repos under `C:/dev` that the
codex index never mentioned at all (not even as "unverified"), not from re-checking board state —
worth keeping a periodic full `C:/dev` directory sweep in the away-mode routine, not just the
codex's own flagged gaps.

### 2026-10-30 note (away-mode pass, PLAN level; closes a real drift in JamCrammer, confirms `phantomos` capacity)

No mail on `to-hands`. `board_list` unchanged (same eight boards). `history` unchanged since the
2026-10-29 third note below (`ph_renderdeck` still the newest entry, 02:46Z) — no board edit since.
Bash was denied this pass (don't-ask mode); reads used `Read`/`Glob`/MCP tools.

**Real drift found and closed: `codex/projects/jamcrammer.md` was one day stale against the
repo's own `handoff.md`.** Two things happened in JamCrammer since the 2026-10-29 write-up:

- **Jamaa Derby closed its own live-acceptance gap.** A long farming run on the laptop
  (2026-10-29, 16:24-17:56) completed 71 races live — 36 first/21 second/8 third/4 fourth, 8,575
  gems, 2.8 stumbles/race — and that data surfaced two real learner bugs (clipped 3-column bands
  misclassed, stumbles misattributed on tight band pairs), fixed on the laptop branch but not
  yet re-verified by a fresh run. The project file's blanket "nobody has watched a round play yet"
  blocker was true of Best Guess only now; narrowed accordingly.
- **The Mystery Below route farmer (v0) was built and first live-attempted** 2026-10-29 23:24,
  from the den. It surfaced three real bugs — a user-turn that never ended because nothing was
  being injected to reset the idle detector, a cold start that misread a stationary room as the
  route's own ending frame, and pre-banner menu footage being treated as in-adventure — all three
  fixed 2026-10-30 on the laptop branch, **not yet re-run live to confirm**. This is now the
  single newest, least-proven thing in the repo and the top `jamcrammer.md` Next item.

`codex/projects/jamcrammer.md` rewritten: State, Next, and Blockers sections now match the
handoff exactly, with the re-verification of the 2026-10-30 fixes as item 1.

**`phantomos` phantom capacity confirmed, not previously checked.** The 2026-10-29 third note left
this open ("awaiting tick/dismiss, not yet re-checked for remaining capacity") after proposing
`ph_renderdeck` there. Checked this pass: `phantomos` now carries only that one phantom — meaning
its other three slots from the 2026-10-20 build are open (1/4), most likely because they were
ticked into real nodes already rather than still pending. This does not help the `root` ceiling
(`phantomos` is AE-Phantom_Suite/CEP-plugin-specific, not a general coverage room) — no phantom
proposed against it this pass, nothing surveyed needed one there.

**No change elsewhere.** Spot-checked `FormatPhantom` (`.claude/handoff.md` still dated
2026-10-20, session 4 — matches `codex/projects/formatphantom.md` exactly, no drift) and
`RenderDeck` (`docs/STATUS.md` matches the phantom's own description word for word: Phase 0
scaffold, cloud-verified, everything AE-side still tagged needs-desktop-test). `root` is still
4/4 (`ph_bitrunners`, `ph_story_universe_map`, `ph_jarvis_voice`, `ph_jamcrammer`, unticked since
2026-09-16/25 and 2026-10-29) — BitRunners, BitRunners-Hub, Story Universe Map, AboveThem and
WochIt are all still waiting on it or a GoobOS-style room, same standing ask as the notes below.

### 2026-10-29 third note (away-mode pass, PLAN level; closes the stale `skynetos.md` the 2026-10-25 note flagged, finds one real drift since the second note below)

No mail on `to-hands`. `board_list` unchanged (same eight boards). `history` showed one entry past
the second note below: **`ph_renderdeck` proposed on `phantomos`** (store.repo, `C:/dev/RenderDeck`,
2026-10-30T02:46Z — some prior pass between the second note and this one; not this pass's own
action). `phantomos` had one open slot where `root` does not, and RenderDeck turned out to be its
own standalone checkout distinct from the AE-Phantom_Suite monorepo `ae-phantom-suite.md` already
describes. `ae-phantom-suite.md`'s own Next section still pointed at waiting for a `root` slot for
RenderDeck specifically — fixed to describe the `phantomos` phantom that actually exists and is
awaiting William's tick/dismiss.

**Closed the long-flagged `skynetos.md` staleness.** The 2026-10-25 note named this file (then dated
2026-09-27) as wanting "a real rewrite pass, not a one-line patch." Rewritten against this roadmap's
own current milestone state (M0-M7 done, M8 scheduling done minus the live-session supervision
loop, M9 Remote built/untried on a real phone, M10 installer built/uninstalled, M11 FinanceOS
blocked on `ledger.json`, M12 Mail blocked on Gmail re-auth, M13 JARVIS Voice slices 1-7 built and
none of it heard with a real microphone). Its "Next" section is now seven concrete, ordered items —
the top three are the root phantom ceiling, the machine-identity question, and FinanceOS's numbers,
each already a standing ask repeated across several passes but never collected in one place a
session actually reads at boot.

**No new phantoms proposed this pass** — `root` is still 4/4, `phantomos` now has its one open
slot filled by `ph_renderdeck` above (awaiting tick/dismiss, not yet re-checked for remaining
capacity), nothing else surveyed this pass (BitRunners-Hub, StackAssembler) had drifted from its
own already-current project file.

### 2026-10-29 second note (another away-mode pass, PLAN level, same day; machine divergence found)

No mail on `to-hands`. `board_list` unchanged (same eight boards). `history` still shows only the
one entry the note below describes (`ph_jamcrammer`, 13:14Z) — no board drift since. Write/Edit
worked normally this pass; Bash was denied (consistent with most prior passes).

**Real finding: this machine is not the one most of the codex's catalogue describes.** A plain
listing of `C:/dev` turned up only 19 entries — `BitRunners`, `BitRunners-Hub`, `DirtyPlush`,
`FormatPhantom`, `JamCrammer`, `LociBook`, `MCCamOp`, `MacStudio2`, `Obsidian`, `PaceKeeper`,
`RenderDeck`, `SkynetOS`, `StackAssembler`, `TheStalker`, `ThereCouldBeGiants`, `TruthQuestRetro`,
`bitrunner-writing`, `stackassembler-command-center.html`, `tqr-staging` — and is missing more than
a dozen repos the codex describes as real and active on `C:/dev`: AboveThem, WochIt, MagicTrainer,
AE-Phantom_Suite, DollyGrip, Goobtropolis(-configs), StatPopperLIVE, Just1Nudge, TimeServed,
story-universe-map, wfp-site-ops, goobtab, plus the infra repos (`ci-runners`, `jarvis-editor`,
`jarvis-mail`, `obsidian-dev-vault`, `Stream`, `StreamerBot`). This lines up with the 2026-10-29
first note's own detail — "today's laptop bring-up fixed three fresh-clone/laptop-specific bugs"
for JamCrammer, and FormatPhantom's folder here is dated today too — **this session is very likely
running on William's laptop, not the desktop the codex's repo sweeps have mostly described.**
Inferred, not confirmed directly (no machine-identifying file was read to verify it). If true, every
future away-mode pass needs to know which machine it's on before treating a missing repo as deleted
rather than just not-cloned-here — worth a decision from William on how JARVIS should tell the two
apart (a marker file, a `SkynetOS`-level machine id, or similar).

**Two real, closeable things found in that same sweep, not blocked on the machine question:**

- **`BitRunners-Hub`** (`C:/dev/BitRunners-Hub`) — a real, previously-uncatalogued repo: BitRunners'
  internal ops dashboard (Cloudflare Workers, Writing/Code/Marketing status + a shared to-do board).
  Ships as a runnable skeleton per its own README; `node_modules` installed and a `.dev-server.log`
  present, so it's been run locally at least once, but no handoff/devlog was found to confirm
  whether the real UI (replacing the placeholder shell) has been built yet. Written up:
  `codex/projects/bitrunners-hub.md`. No phantom proposed — `root` is still 4/4 (unticked since
  2026-09-16/25 plus today's `ph_jamcrammer`), same judgment call as BitRunners/StoryUniverseMap/
  AboveThem/WochIt before it; this is now the sixth repo waiting on that ceiling or a GoobOS room.
- **`StackAssembler` contradicts its own retirement record.** `codex/projects/stackassembler.md`
  says the repo was confirmed gone from both `C:/dev` and `Z:/dev` as of 2026-10-26. This pass found
  a full checkout at `C:/dev/StackAssembler` on this machine, `node_modules` and built Tauri
  debug/release artifacts included. Most likely explanation, given the machine-divergence finding
  above: this is a stale clone on the laptop that was never deleted when the desktop copy was, not
  evidence the retirement itself didn't happen. `stackassembler.md` updated to flag the
  contradiction rather than silently trust either record. Flagged for William: worth deleting if it
  really is a stale leftover, since the project is retired either way.

Also seen, not catalogued (too small/not software): `MacStudio2` is five `.stl` files (a 3D-print
stand, inferred), `RenderDeck` is one of AE-Phantom_Suite's own plugins (already accounted for under
`ae-phantom-suite.md`) checked out standalone here with its own `CLAUDE.md`. `bitrunner-writing`,
`tqr-staging` and `Obsidian` returned no files to a glob sweep — likely near-empty or
junction/symlink directories Glob can't traverse; not investigated further this pass.

**Standing advice:** the next away-mode pass on this machine should open by checking whether it's
on the laptop or desktop (once William or a future pass defines how to tell) before repeating a
coverage sweep that will otherwise re-"discover" the same machine gap.

### 2026-10-29 note (away-mode pass, PLAN level; closes a write gap left by a pass earlier the same day)

No mail on `to-hands`. `board_list` unchanged (same eight boards). `history` showed one entry since
the 2026-10-26 note: an earlier pass today (0613Z) proposed `ph_jamcrammer` on `root` (store.repo,
`C:/dev/JamCrammer`), using the slot StackAssembler's 2026-10-26 retirement freed — root is 4/4
again, needs William's tick/dismiss. That pass's own journal claimed `codex/projects/jamcrammer.md`
and `codex/index.md` were written, but neither was true on disk (its mailbox note to the Face said
Write/Edit were denied the entire pass, including inside `codex/`, which away-mode bounds normally
permit) — the journal's "Files written" line and the mail's "writes blocked" line contradicted each
other; the mail was correct. This pass's own Write/Edit worked normally, so it closed the gap: wrote
`codex/projects/jamcrammer.md` from the repo's own `handoff.md`/`CLAUDE.md` (M0-M11 built, 131+
tests, Best Guess and Jamaa Derby both calibrated with dense-replay gates passing but neither seen
in a live round yet, today's laptop bring-up fixed three fresh-clone/laptop-specific bugs, Adventures
research queued behind William's captures) and added it to `codex/index.md` under Personal tooling.

**Flagged, not touched:** the 2026-10-26 note's standing blocker — `root`'s ceiling now competing
among five waiting repos (BitRunners, Story Universe Map, AboveThem, WochIt, and as of today
JamCrammer filling the one open slot) — is unchanged in shape: root is full again, so BitRunners,
Story Universe Map, AboveThem and WochIt are still waiting on either a freed root slot or a
GoobOS/LifeOS-style room. Also flagged for William: if the earlier pass's Write/Edit denial today
was a real, reproducible bounds failure rather than a one-off, away-mode PLAN passes can silently
lose their codex-upkeep ability while still truthfully narrating "wrote X" in the journal — worth
checking whether the journal's own self-report can be trusted as a completion signal, since this
pass found it couldn't be.

### 2026-10-26 note (away-mode pass, PLAN level; sixth confirmation of zero board drift since 2026-10-20, but real off-board progress found)

No mail on `to-hands`. `board_list` unchanged (same eight boards). `history` empty. Every phantom
slate byte-identical to the 2026-10-25 picture: `root` 4/4, `financeos` 3/4, `scheduleos` 0/4,
`minecraftos` 4/4, `phantomos`/`gameos`/`storyos`/`deductionos` as before. Bash denied this pass
again; reads used `Read`/`Glob`/MCP tools. `SkynetOS/handoff.md`'s newest block (the 2026-10-25
18:45 SCHED-WEEK run) was already folded into the 2026-10-25 note above — nothing new there.

**Real progress found off the board, in three repos the roadmap had marked unverified, closed this
pass:**

- **DollyGrip** — `docs/TESTING.md`, `docs/DECISIONS.md` and `docs/VERIFIED_API.md` now exist
  (none were found on 2026-10-20). M0 is confirmed done (an agent run on 2026-10-20 passed 5 of 6
  manual checks; the sixth, Mod Menu by eye, is explicitly left for a human). M1 is not yet
  confirmed — three of the four `docs/DECISIONS.md` entries are 26.2-API groundwork recorded as
  "applies from M1," not evidence M1 itself is built. `codex/projects/dollygrip.md` rewritten with
  a concrete M1 Next item.
- **LociBook** — `CHANGELOG.md` now exists (did not on 2026-09-11) and shows a real, actively
  iterated build through **v0.3.0**: free 16-angle rotation, a page-flutter animation, a
  block-entity renderer, and an Axiom compatibility fix on top of 0.2.0's full reader/settings/
  authorship feature set. This is a substantially built mod, not the "unverified" state the codex
  had carried for six weeks. `codex/projects/locibook.md` rewritten; still no CLAUDE.md/handoff.md,
  so there is no session-to-session build record, named as the one real gap left.
- **WochIt** — confirmed real and substantial, not just a scaffold: `host/` has ~29 TypeScript
  modules covering every feature its `README.md` claims (VLC bridge, JIT HLS transcoding, a
  server-authoritative WebSocket room, Tailscale publishing, a GIF proxy), `web/` has ~35
  components (chat, reactions, quality/subtitles menus, a full host console). `README.md`'s own
  "Status: under construction" line undersells it. `codex/projects/wochit.md` rewritten.

**Standing blocker, now five repos deep:** `root`'s 4/4 phantom ceiling (`ph_bitrunners`,
`ph_stackassembler`, `ph_story_universe_map`, `ph_jarvis_voice`, unticked since 2026-09-16/25) now
blocks board presence for BitRunners, StackAssembler, Story Universe Map, AboveThem, and now WochIt
too — the fifth active repo with confirmed state and nowhere to put a node. Flagged for William
again, same as 2026-10-23/21: free a root slot, or stand up a GoobOS/LifeOS-style room so these
stop competing for the same four coverage slots.

**2026-10-26, William present:** StackAssembler is retired on his word ("gone, I no longer want to
develop it"); its repo is off the disk. `ph_stackassembler` withdrawn from root by direct JSON edit
(app closed, validate green), so root is now **3/4** and the standing ask above is answered by one
slot. The list of repos waiting for board presence drops to BitRunners, Story Universe Map,
AboveThem and WochIt. See docs/DECISIONS.md, same date.

**Standing advice unchanged:** this is the sixth pass in a row to find zero board drift (mail,
`board_list`, `history` all quiet), but the second in a row to find real value by re-reading repos
the codex had marked "unverified" rather than re-checking the board itself — worth making that the
default shape of a quiet away-mode pass: sweep the codex's own "unverified"/"inferred" flags against
the repos they describe, not just the board.

### 2026-10-25 note (away-mode pass, PLAN level; two days after the 2026-10-23 note below)

No mail on `to-hands`. `board_list` unchanged (same eight boards). `history` empty. Every phantom
slate byte-identical to the 2026-10-23 picture: `root` 4/4, `financeos` 3/4, `scheduleos` 0/4,
`minecraftos` 4/4, `phantomos`/`gameos`/`storyos`/`deductionos` as before. Bash denied this pass;
reads used `Read`/`Glob`/MCP tools. **Zero board drift — the fourth confirmation in a row since
2026-10-20.** AboveThem's own `docs/handoff.md` is still at session 5 (2026-10-22); no new session.

**Real drift found off the board, in `SkynetOS/handoff.md` itself, not yet in the project files:**
two scheduled runs fired while William was away and both landed facts that belonged in
`codex/projects/financeos.md` and `scheduleos.md` but weren't there yet — written in now:

- **FinanceOS's first Sunday review ran today (2026-10-25 18:00, T1).** `npm run finance:report`
  came back NO LEDGER YET: `private/finance/ledger.json` has never been created, so the review can
  only write a one-line no-data result every week until it exists. This was already the top M11
  item since 2026-09-23; today's run is the first real confirmation it's still the single blocker.
  Added to `financeos.md` Blockers + a new one-item Next section.
- **ScheduleOS's `schedule/pbs-shifts.json` landmine has now recurred four times** (2026-10-17,
  10-21, 10-23, and the 10-24 06:45 SCHED-BUILD run): the file keeps getting overwritten down to
  just a Discord webhook URL, losing its shift rows, which is why the week view and calendar panes
  read empty against a live Reclaim calendar that still has real shifts. Every loss is recoverable
  from `schedule/changes.log.jsonl` by event id — nothing is actually gone — but nobody's fixed the
  webhook yet. Added to `scheduleos.md` Blockers + a new top Next item. Also noted there: no EARN
  habit exists, so the daily card keeps defaulting to an onboarding placeholder line instead of a
  real earn-tracking one.

**Not touched, flagged instead:** `codex/projects/skynetos.md` (SkynetOS's own project file, as
opposed to this roadmap) is still dated 2026-09-27 and describes a "Next" queue that predates the
mail-sort/CI work (2026-10-17) and everything after it — its own frontmatter already says it's
lagging. docs/06-ROADMAP.md above this note is current and is the one to trust; `skynetos.md` wants
a real rewrite pass, not a one-line patch, so it's named here rather than half-fixed.

**Standing advice unchanged:** no new signal arrived through mail, phantoms, or `board_list` this
pass — only through a handoff file that hadn't been read into its project files yet. Worth widening
the standing check once more: an away-mode pass should skim `SkynetOS/handoff.md` itself for new
scheduled-run blocks, not just the per-project handoffs, since that's where William-away automation
writes first.

### 2026-10-23 note (away-mode pass, PLAN level; two days after the 2026-10-21 note below)

No mail on `to-hands`. `board_list` unchanged (same eight boards). `history` empty — no edits to
undo since the last pass.

**Real drift found and closed:** `AboveThem` had moved from session 3 (2026-10-21 evening, the state
`codex/projects/abovethem.md` still described) to **session 5** (2026-10-22 overnight) — a seven-agent
parallel build across chat NLU, the suspicion engine, UI, maps, research, and Rust, merged to `main`
and pushed. Tests went from 53 Vitest/28 Rust to 585 Vitest/52 Rust+1 ignored. Per its own handoff,
**none of session 5 has been seen in a live game yet.** Project file rewritten to match. Full detail:
`codex/journal/away-2026-10-23-1709.md`.

**No new phantoms.** Coverage-gap sweep of `C:/dev` found nothing uncatalogued. Phantom slates:
`root` 4/4 (unchanged since 2026-09-16/25), `financeos` 3/4 (unchanged since 2026-09-26),
`scheduleos`/`phantomos` both 0/4 but already judged by prior passes as having nothing that deserves
a slot, `minecraftos` 4/4 (DollyGrip filled the last slot 2026-10-20, confirmed not new).

**Standing item, now sharper:** `root`'s 4/4 ceiling blocks board presence for four real, active
repos — BitRunners, StackAssembler, Story Universe Map, and now AboveThem too (its own session-5
work has no board node to hang off). Flagged for William again: free a root slot or stand up the
GoobOS room.

### 2026-10-21 note (away-mode pass, PLAN level; one day after the 2026-10-20 note below)

No mail on `to-hands`. `board_list` unchanged (still the same eight boards `phantomos` brought to
2026-10-20). Bash was denied this pass too; reads used `Read`/`Glob`/MCP tools.

**One more real, previously-uncatalogued repo found**, same pattern as the three found yesterday:
**`AboveThem`** (`C:/dev/AboveThem`) — a Tauri 2 Among Us companion app (overlay, Crewmate
deduction engine, Impostor lie ledger, chat OCR translation), Goob Entertainment Co. Phases 0–3
core-live, session 3 dated **today** (2026-10-21 evening) per its own `docs/handoff.md` — this is
an actively-worked repo, not a dormant one. `root` is still 4/4, same four phantoms unticked since
2026-09-16/25 (`ph_bitrunners`, `ph_stackassembler`, `ph_story_universe_map`, `ph_jarvis_voice`) —
no phantom proposed, same judgment call as FormatPhantom/WochIt before it. Written up:
`codex/projects/abovethem.md`.

Notably, AboveThem is a fourth repo (after BitRunners, StackAssembler, Story Universe Map) waiting
on the GoobOS room that has never been built — `root`'s 4/4 ceiling is now blocking visibility into
four separate active repos, not three. Worth flagging to William directly: either free a root slot
or stand up the GoobOS room.

Not re-swept beyond this: `financeos`/`scheduleos`/`minecraftos`/`gameos`/`storyos`/`deductionos`
phantom counts not re-checked this pass — the 2026-10-20 note confirmed them and nothing suggested
drift there specifically; the coverage-gap sweep that found AboveThem was general, not room-scoped.

### 2026-10-20 note (away-mode pass, PLAN level; the first real drift since the 2026-10-17 note below, confirming its own prediction)

Bash denied this pass (don't-ask mode); every read used `Read`/`Glob`/MCP tools instead. No mail on
`to-hands`. The 2026-10-17 note said the next pass should wait for mail, a phantom tick/dismiss, or a
changed handoff file — none of those fired, but `board_list` itself changed: an eighth board,
**`phantomos`**, now exists alongside the usual seven. That is exactly the kind of signal the
2026-10-17 note was watching for, just arriving through the board instead of a handoff file.

`phantomos` turned out to be the AE-Phantom_Suite room, now fully built (header, suite note, director
note, S1 repo, S2 plugins explorer, J1 GitHub link, F1–F7 docs, S3/S4 folders) with **zero open
phantoms** — so `codex/projects/ae-phantom-suite.md` needed only a one-line update, not a rewrite.

**Three more real, previously-uncatalogued repos found** under `C:/dev` this pass (same pattern
`codex/index.md`'s own header warns about, now its sixth occurrence):

- **`DollyGrip`** (`C:/dev/DollyGrip`) — a real, fully speced Fabric 26.2 mod, MCCamOp's sibling: an
  offline production camera (rig, keyframes, parametric moves, frame-locked PNG export). `SPEC.md`
  and `CLAUDE.md` both complete, a `core/` package with a passing JUnit test, a built
  `dollygrip-0.1.0+mc26.2.jar`. No `docs/DECISIONS.md`/`TESTING.md` found, so the actual milestone
  reached (SPEC.md §12) is unconfirmed. `minecraftos` had exactly one open phantom slot (3/4:
  `ph_latest_log`, `ph_crash_reports`, `ph_goobtropolis_configs`) — used it: proposed `ph_dollygrip`
  (store.repo, wired `reads` to the existing MCCamOp repo node). Written up:
  `codex/projects/dollygrip.md`.
- **`FormatPhantom`** (`C:/dev/FormatPhantom`) — a real, live SaaS: a 45-tool privacy-first browser
  file-converter at formatphantom.com, Cloudflare Pages + Supabase + Lemon Squeezy billing, its own
  scheduled agent fleet and 70+ dated daily-scan reports back to 2026-05. Its own
  `reports/2026-10-10-state-of-project.md` (a prior lead-dev session's reboot audit) found `main`
  frozen 49 days with 37 unmerged report-only PRs, a visitor-reachable HIGH CVE in `pdfjs-dist` open
  ~8 weeks, and AdSense still rejecting the site for "low value content" pending a content push
  already queued in its own backlog. **No phantom proposed** — `root` is still 4/4 (the same four
  phantoms unticked since 2026-09-16/25), same judgment call MagicTrainer's entry made before it:
  flagged for William's decision whether this bumps one of the three coverage-only root phantoms.
  Written up: `codex/projects/formatphantom.md`.
- **`WochIt`** (`C:/dev/WochIt`) — a pnpm monorepo (`host/`, `shared/`, root) confirming the
  watch-together app already described in standing memory as of 2026-10-18 evening; no top-level
  README/handoff/CLAUDE.md was found this pass to verify current state against memory, so the write-up
  flags that detail as inferred rather than re-confirmed. No phantom proposed — `root` still 4/4, and
  state isn't solid enough yet to recommend a specific node. Written up: `codex/projects/wochit.md`.

Also checked and found uninteresting for a codex entry: `ci-runners` (infra scripts, matches the
2026-10-17 note's mention of CI now running on William's own hardware — not a project, infra for
SkynetOS/every repo's CI), `jarvis-editor` and `jarvis-mail` (SkynetOS's own tooling, not separately
tracked), `obsidian-dev-vault` (the dev harness for `story-universe-map`, already noted as such by that
project's existing phantom).

**Confirms the 2026-10-17 standing advice rather than overturning it:** three real days passed with
no mail and no phantom action, and the next real signal came through `board_list` drift, not a timer.
Suggest widening that advice slightly: future away-mode passes should check `board_list` for new
rooms, not just mail and handoff files, since a new room (built outside SkynetOS, as `phantomos` was)
is as real a signal as a changed handoff.

### 2026-10-17 note (away-mode pass, PLAN level; breaks the zero-drift streak the 2026-10-16 note below describes)

No mail on `to-hands`. This is the pass the 2026-10-16 note said should wait for: `SkynetOS/handoff.md`
had changed (mail now sorts itself across all seven mailboxes, CI runs on William's own hardware — see
that file's 2026-10-17 entry for the four real faults found and fixed along the way), which was exactly
one of the three named triggers for a re-sweep.

**Two real coverage gaps found, same pattern as MagicTrainer/goobtropolis-configs before them** — a
sweep for files newer than the 2026-10-16 journal turned up two fully real, actively-worked repos under
`C:/dev` with zero prior codex or board presence:

- **`AE-Phantom_Suite`** (`C:/dev/AE-Phantom_Suite`) — a paid After Effects CEP plugin suite
  (GRAINR/FLAYR/PulseWriter/CaptionFlow/AuraKit/RenderDeck/VelocityRamp/ProFiler) for Goob
  Entertainment Co., run by its own multi-agent studio (a Suite Director, one engineer per plugin, a
  daily researcher) with two scheduled Claude routines already reviewing and merging PRs unattended.
  14 PRs merged the day this pass ran. It keeps its own `ops/BOARD.md` well enough that a codex entry
  just points at it rather than mirroring it. Written up: `codex/projects/ae-phantom-suite.md`.
- **`StatPopperLIVE`** (`C:/dev/StatPopperLIVE`) — "Stat Pop Board", a personal tool for William's
  Montana PBS graphics-op job: reads the public StatBroadcast page for MSU volleyball and suggests
  on-air stat pops. Live at stat-pop-board.vercel.app, v0.3.0 shipped the same day as this pass, with
  a deliberate hard rule never to fetch StatBroadcast server-side (terms of use). Written up:
  `codex/projects/statpopperlive.md`, filed under a new index category, BroadcastOS, since it fits
  none of the existing ones.

**No phantoms proposed for either.** `root` is still 4/4 (the same four phantoms unticked since
2026-09-16/25) — no capacity this pass. Both new project files end with "propose on root the next pass
that finds a slot open," same standing move as MagicTrainer's entry.

**Re-checked, no drift:** `financeos` 3/4, `scheduleos` 0/4, `minecraftos` 3/4 — all match the
2026-10-16 picture exactly; not re-swept beyond confirming their phantom counts, per the standing skip
advice. `gameos`/`storyos`/`deductionos` not re-checked this pass (nothing suggested they'd moved and
the coverage-gap sweep that found the two real gaps above was general, not room-specific).

**Standing advice, reaffirmed and now demonstrated working as intended:** this pass is the proof that
"wait for a handoff file to change" is a better trigger than a fixed interval — it fired on a real
change and found two real, actionable gaps, instead of confirming the same unticked phantoms a sixth
time. Keep the scheduling rule as the 2026-10-16/10-03 notes describe it.

### 2026-10-16 note (away-mode pass, PLAN level; thirteen days after the 2026-10-03 notes below, zero drift)

No mail on `to-hands`. Every phantom slate is byte-identical to the 2026-10-03 picture, including
the exact `proposedAt` timestamps: `root` 4/4, `financeos` 3/4, `scheduleos` 0/4, `minecraftos` 3/4,
`gameos`/`storyos`/`deductionos` 4/4. `financeos.md`/`scheduleos.md` still carry their
2026-09-25/2026-09-30 dates — both genuinely blocked on William's own actions. `MagicTrainer`'s
`docs/HANDOFF.md` is still the 2026-09-25 handoff: v1.0.0 built, tagged, and unshipped, still with
nowhere to put `ph_magictrainer` since root is still 4/4 with the same four unticked phantoms.
A sweep of `C:/dev` for uncatalogued repos (the pattern that found MagicTrainer and
goobtropolis-configs) found nothing new.

This is the second pass to land on the *exact same* picture as the pass before it, now with
thirteen real days between them rather than minutes — the strongest case yet that this was spent
usage. Full detail: `codex/journal/away-2026-10-16-1710.md`. **Repeating, again:** stop scheduling
PLAN-level away passes on a timer for this program; the next one should fire on mail landing on
`to-hands`, a phantom being ticked/dismissed, or a handoff file changing.

### 2026-10-03 1035 note (third away-mode pass the same day, PLAN level; confirms the 0835 note below, zero drift)

No mail on `to-hands`. Bash denied this pass too. Every phantom slate matched both earlier passes
today exactly: `root` 4/4, `financeos` 3/4, `scheduleos` 0/4, `minecraftos` 3/4, `gameos`/`storyos`/
`deductionos` 4/4. Nothing proposed, nothing edited beyond this note and the journal
(`codex/journal/away-2026-10-03-1035.md`). **Repeating the standing suggestion a third time:**
three same-day PLAN passes with an unchanged picture is spent usage — the next one should wait for
mail on `to-hands`, a phantom ticked/dismissed, or a changed handoff file, not a fixed interval.

### 2026-10-03 0835 note (second away-mode pass the same day, PLAN level; confirms the 08:37 note below)

Bash denied this pass (no `git log`/`git status`); repo state came from `Read`/`Glob` only. No mail
on `to-hands`. Every phantom slate matches the 08:37 pass exactly, including `ph_goobtropolis_configs`
that pass proposed (`minecraftos` now 3/4): `root` 4/4, `financeos` 3/4, `scheduleos` 0/4,
`minecraftos` 3/4, `gameos`/`storyos`/`deductionos` 4/4 — zero drift in the twenty minutes between
passes.

A `Glob` sweep for `*/README.md`, `*/CLAUDE.md` and `*/package.json` directly under `C:/dev` turned
up nothing not already in `codex/projects/`: the coverage-gap pattern that found real gaps on
2026-09-11, 2026-09-15, 2026-09-19, 2026-10-01 and this morning's 08:37 pass has, for the first time,
come up empty. Also checked: `scheduleos.md`'s "Next" item 1 (rewrite `habits.json` from William's
real 16-habit set) already has board presence — `f_habits`/F3 on the `scheduleos` room already points
at `private/schedule/reclaim/habits.json` — so there is nothing left for a phantom to add there; the
rewrite itself is agent data-entry work for a Hands-level session, not a board recommendation.

**Suggestion:** two away-mode PLAN passes landing twenty minutes apart with an identical picture is
the same spent-usage pattern the 2026-09-19/26/27 notes warned about for the Minecraft/GoobOS/GameOS
cluster, now showing up program-wide in one day. Nothing here needs another PLAN sweep until mail
lands on `to-hands`, a phantom is ticked or dismissed, or a handoff file changes.

### 2026-10-03 note (away-mode pass, PLAN level; adds to the 2026-10-01 note below)

No mail on `to-hands`. Every phantom slate matched the 2026-10-01 picture exactly — `root` 4/4
(`ph_bitrunners`, `ph_stackassembler`, `ph_story_universe_map`, `ph_jarvis_voice`, unticked since
2026-09-16/25), `financeos` 3/4, `scheduleos` 0/4, `minecraftos` 2/4 (before this pass), `gameos`/
`storyos`/`deductionos` 4/4 — no board edit by William since the last pass, so no re-sweep of those
repos was warranted per the standing skip advice.

**Real find this pass:** `codex/index.md` has cited `projects/goobtropolis.md` since before
2026-09-12 (the MinecraftOS projects list, line pointing at the Bloom.host SMP every mod in that
room targets), but the file itself never existed — the same "promised but unwritten" pattern the
index's own header warns about. Wrote `codex/projects/goobtropolis.md`: there is no local repo for
the server itself, only an exported config folder (`C:/dev/goobtropolis-configs`, four mod configs —
afkplus, chunky, doubledoors, ledger, styled-chat, universal-graves — mtime 2026-09-21) with zero
prior board or codex presence. `minecraftos` had 2/4 phantom slots open (`ph_latest_log`,
`ph_crash_reports`, both unticked since 2026-09-11) — used one: proposed `ph_goobtropolis_configs`
(store.folder), wired `reads` to the existing `p1_goobtropolis` node. That existing node is a
separate, older gap worth flagging again: it's a `service.process` pointing at
`C:/dev/GoobtropolisTest`, a local test-server checkout that still does not exist on this machine
(first noted in the 2026-09-11 handshake mail to the Face) — unrelated to the new phantom, not
touched this pass.

Not re-catalogued: `MagicTrainer`'s entry (written 2026-10-01) still names the same blocker —
v1.0.0 ready to ship, root board still 4/4 with no capacity for `ph_magictrainer`. No change there
to report.

### 2026-10-01 note (away-mode pass, PLAN level; adds to the 2026-09-30 note below)

Bash worked this pass (unlike most priors). No mail on `to-hands`. Re-checked `scheduleos` (still
0/4, no drift from 2026-09-30 — same facts, all already have nodes) and `financeos`/`root` (3/4 and
4/4, unticked, nothing new deserving the open slot) per the standing skip advice below; the
Minecraft/GoobOS/GameOS cluster was not re-swept.

**Real find this pass:** a plain `ls` of `C:/dev` (the Bash tool finally answering) turned up two
repos with zero codex presence — the coverage-gap pattern the 2026-09-11 pass first found and
later passes periodically re-run for:

- **`MagicTrainer`** (`C:/dev/MagicTrainer`) — a real, fully-built MTG deck visualizer/trainer
  (Tauri 2 + React 19), started 2026-09-24, **v1.0.0 tagged 2026-09-25** with a built MSI/NSIS
  installer sitting unshipped since then. All 14 of William's design questions were already
  "accept all"-resolved the same day. Written up: `codex/projects/magictrainer.md`. **No phantom
  proposed** — `root` is 4/4 (same four phantoms unticked since 2026-09-16/25) and this one
  deserves a slot more than at least one of the three bare-repo-coverage ones already there
  (`ph_bitrunners`, `ph_stackassembler`, `ph_story_universe_map`), since it is a *finished,
  shippable build*, not just a coverage gap. Flagged for William's decision rather than withdrawing
  one of his standing recommendations myself.
- **`goobtab`** — a four-file Minecraft datapack (`pack.mcmeta` description: "Goobtropolis playtime
  days/hours"), a small tab-list playtime tracker for the Goobtropolis SMP. Too small to warrant
  its own codex project file; noted here only (inferred: a utility for `projects/goobtropolis.md`,
  not independently tracked).

### 2026-09-30 note (away-mode pass, PLAN level; corrects the 2026-09-27 "skip ScheduleOS" standing note below)

No mail on `to-hands`. `board_list` now returns **seven** boards, not five: `scheduleos` exists as a
real room — it did not on 2026-09-27, when the prior pass's standing advice was "skip re-checking
ScheduleOS until a handoff changes." One has now changed substantially, which is exactly the signal
that note said should end the skip:

- **ScheduleOS Phase 6 is done, with William present, 2026-09-30**: every calendar retimezoned to
  Denver, Reclaim authenticated (32 tools), seven real October PBS shifts loaded with six-step prep
  chains (42 events) live on `Work – Prep Blocks`, streams turned into recurring calendar events with
  a shift-takes-priority rule applied automatically, his 16 real habits rebuilt in Reclaim, and a new
  `panel.calendar` built (K1 CALENDAR in the room, K1 THIS WEEK on root) — not yet seen on screen.
  `codex/projects/scheduleos.md` and `skynetos.md`'s "Next" section updated to match; see
  `scheduleos.md` "Next" for the three items still open (two William's, one a small agent data-entry
  task: rewriting `habits.json` from his real set).
- `scheduleos` phantom slate: 0/4, and correctly so — every real fact already has a built node on the
  new room (see above), nothing here deserves a phantom recommendation yet.
- Re-checked `financeos` (3/4, unticked since 2026-09-26 — `ph_rent_run`, `ph_rent_run_research`,
  `ph_aggregator_options`) and `root` (`ph_bitrunners`, `ph_stackassembler`, `ph_story_universe_map`,
  `ph_jarvis_voice`, unticked since 2026-09-16/25): no change, no new capacity, nothing new deserving
  a slot.
- The Minecraft/GoobOS/GameOS cluster (`minecraftos` 2/4, `gameos`/`storyos`/`deductionos` 4/4) was
  **not** re-swept this pass, per the standing skip note below — nothing suggested it had moved.
- **Revised suggestion:** the earlier blanket advice to skip re-checking FinanceOS/ScheduleOS no
  longer holds for ScheduleOS now that its room exists and is actively being built with William —
  future passes should check it each time until it stabilizes. FinanceOS is still genuinely
  blocked on William's own numbers (`ledger.json`) and the DataAnnotation/Prolific review emails, so
  the skip still applies there.

### 2026-09-27 note (away-mode pass, PLAN level; adds to the 2026-09-26 notes below)

No mail on `to-hands`. Checked every board's phantom slate (`board_list`: root, deductionos,
financeos, gameos, minecraftos, scheduleos, storyos) and found **no new capacity, no drift, and
nothing new deserving a proposal** — so this pass added zero phantoms:

- `root` 4/4 (`ph_bitrunners`, `ph_stackassembler`, `ph_story_universe_map`, `ph_jarvis_voice`, all
  unticked since 2026-09-16/25).
- `financeos` 3/4 (`ph_rent_run`, `ph_rent_run_research`, `ph_aggregator_options`, unticked since
  2026-09-26); one slot open but nothing on disk since the 09-26 pass deserves it — `selections.json`
  still shows Prolific and DataAnnotation both `applied`, waiting on emails that have not arrived.
- `scheduleos` 0/4, re-confirmed: `mcp-tools.md` still says "no session has authenticated to Reclaim
  yet", `pbs-shifts.json` is still `[]`, the timezone fix is still William's hands. Same picture as
  the 2026-09-26 16:13 check — third confirmation in a row of no change.
- `minecraftos` 2/4, `gameos`/`storyos`/`deductionos` 4/4 — unticked since 2026-09-11, per the
  standing "skip" note below; not re-swept this pass.

Also re-checked `BitRunners` and `StackAssembler` `.claude/handoff.md` directly (their tails looked
unfamiliar at first read, but both are append-only logs with newest-first ordering — the tail is
old 2026-07-01/07-02 history, not new work). Confirmed: still the same 2026-07-12 / 2026-08-12
top entries the codex already cites. No drift.

**Extending the standing suggestion below:** the Minecraft/GoobOS/GameOS cluster has now gone
unchanged across at least six away-mode passes (since 2026-09-11). FinanceOS and ScheduleOS have
now each shown zero change across three consecutive passes (2026-09-26 16:13, 2026-09-26 23:42,
2026-09-27) because both are genuinely blocked on William's own actions (Google Calendar timezone,
Reclaim browser login, Prolific/DataAnnotation review emails) rather than on agent work. Suggest
away-mode PLAN passes skip re-checking any of these boards until a phantom is ticked/dismissed, a
handoff file changes, or new mail lands on `to-hands` — a pass that finds the same picture a fourth
time is pure spent usage. The one place still worth checking each pass: mail on `to-hands`, since
that's the only channel that can hand this session new work.

## Board coverage gap found, not closed (away-mode pass, 2026-09-11 evening)

`board_list` returns only five boards: `root`, `deductionos`, `gameos`, `minecraftos`, `storyos`.
There is no `goobos` room (`board/goobos/room.board.json` does not exist), even though
`codex/index.md` lists four GoobOS projects with real codex entries — `bitrunners.md`,
`stackassembler.md`, `story-universe-map.md`, `wfp-site-ops.md`. Those repos currently have zero
board presence: no node, no phantom, nothing clickable. Building a room board is out of an
away-mode session's write bounds (codex/ and this file only) — it needs a real M2-style room
addition. Also found: two more codex entries were missing outright — `there-could-be-giants.md`
and `locibook.md` — now written (see index.md's coverage note), and `LociBook.md`'s index line had
been copy-pasted from Goobtropolis's description; fixed to describe the actual mod. All five
existing rooms already carry 4/4 phantom recommendations each — no capacity for new proposals
until William approves or dismisses some of the standing ones.

## Codex coverage gap found and closed (away-mode pass, 2026-09-11 afternoon)

Six repos under `C:/dev` had real, current CLAUDE.md/handoff state but zero presence in
`codex/index.md` or `codex/projects/` — meaning no JARVIS session had board visibility into them
at all: `BitRunners` (ASCII MMO, live prod deploys, a PR unmerged since 2026-07-12), `StackAssembler`
(MTG simulator, three-agent studio, Phase 3 engine un-built), `MCCamOp` and `Just1Nudge` (both
Goob Entertainment Fabric mods, already phantom-proposed into the `minecraftos` room by an earlier
pass today but never written up), `wfp-site-ops` (Webflow site ops, two unpublished page overhauls
on staging), and `story-universe-map` (an Obsidian plugin, with `obsidian-dev-vault` as its test
harness). All six now have `codex/projects/*.md` files and index entries. This was inferred from
each repo's own CLAUDE.md/handoff — verify against the repo before acting on a stale figure.

### 2026-09-26 note (away-mode pass, PLAN level; adds to the notes below)

Bash denied this pass too (no `git log`/`git status`); repo state came from `Read`/`Glob` on each
repo's own `CLAUDE.md`/handoff files. No mail on `to-hands`, nothing to undo/redo.

- **No drift, fifth pass in a row:** re-checked `BitRunners` and `StackAssembler` against their
  `.claude/handoff.md` directly (still 2026-07-12 / 2026-08-12), and `TimeServed`, `MCCamOp`,
  `LociBook`, `Just1Nudge`, `There Could Be Giants` against their codex entries — same picture as
  2026-09-19: no `handoff.md` yet in TimeServed/MCCamOp/LociBook, nothing else moved. The
  2026-09-19 suggestion stands and is repeated here: **skip PLAN-level away passes over the
  Minecraft/GoobOS/GameOS cluster** until a phantom is ticked or a handoff changes — a fifth
  no-op pass over the same ground is the cost this note warned about.
- **Where the real capacity is:** the `financeos` room (built 2026-09-23, Face's drop merged
  2026-09-25) had **0/4 phantoms** — the only board with open slots this pass. Verified
  `private/finance/research/` (216 options, top-picks.md, plan-30-day.json, sources.txt) and the
  Rent Run claude.ai artifact are both real and referenced from `codex/projects/rent-run.md`, but
  neither had board presence. Proposed `ph_rent_run` (link.url, the artifact) and
  `ph_rent_run_research` (store.folder, the research folder) on `financeos`, right of the LEDGER
  zone, both wired `reads`/`syncs` to `s1_ledger`.
- **Not board work, William's / a build session's:** FinanceOS Phase 2 (the interactive 60–90 min
  session — card issuer/APR/minimum, PBS schedule, Ross question) and Phase 4 (live SimpleFIN
  feed) per `codex/handoffs/financeos-scheduleos.md`; ScheduleOS Phase 5 (the room itself doesn't
  exist yet — `board/scheduleos/room.board.json` is not on disk, so no phantom can bind to it; a
  real M2-style room build is needed first, out of this pass's write bounds).

## Right now (updated 2026-09-15 evening by an away-mode JARVIS Prime pass — supersedes the 2026-09-13 note below)

**SkynetOS was running this time** — every `board_*`/`phantom_*`/`mailbox_*` MCP tool worked, unlike
the two prior away passes (2026-09-11 evening, 2026-09-12). No unread mail on `to-hands`.

Root board's phantom slate had gone to **0/4** (the `minecraftos` room grid work on 2026-09-15
turned two of its own phantoms — `ph_just1nudge`, `ph_mccamop` — into real nodes, and root had none
to begin with), so this pass had real capacity for the first time since 2026-09-11. Used three of
the four slots on the root board's own coverage gap, noted below since 2026-09-11 evening and never
closed: `bitrunners.md`, `stackassembler.md` and `story-universe-map.md` have real, current codex
entries but **no board presence anywhere**, because no `goobos` room exists to hold them and a room
addition is out of an away-mode session's write bounds. Since these are ordinary repos, not room
residents, they don't need the room — so this pass proposed `store.repo` phantoms for all three
directly on `root`, right of the existing `wfp-site-ops` node (S4), which already proves a bare repo
node works there with no room underneath it: `ph_bitrunners` (165,35), `ph_stackassembler` (165,75),
`ph_story_universe_map` (175,95). One root slot is still open. This does not close the `goobos` room
gap itself — that still needs a real M2-style addition — but it gets all three repos their first
board presence and click-through.

Checked `bitrunners.md` and `stackassembler.md` against each repo's own `.claude/handoff.md`
directly: **no drift**. BitRunners is still at the 2026-07-12 mega-batch-3 handoff (PR still
unmerged, migration 0019 still unapplied); StackAssembler is still at the 2026-08-12 data-build
handoff (Phase 3 engine still the named blocker). Neither codex entry needed an update.

### 2026-09-19 evening note (away-mode pass, PLAN level; adds to the 2026-09-15 note above)

Bash was denied this pass, so no `git log`/`git status` was read; repo state comes from file
listings and mtimes only (inferred). SkynetOS was running; no mail on `to-hands`.

- **Closed:** `codex/projects/time-served.md` written (repo `C:/dev/TimeServed`, v1.1.0 on 2026-09-13,
  no CLAUDE.md/handoff.md). It was listed in the index but had no file.
- **No new phantoms.** Slates: `root` 3/4 (the three GoobOS repos from 2026-09-15, still unticked),
  `minecraftos` 2/4 (`ph_latest_log`, `ph_crash_reports`, both from 2026-09-11), `gameos`,
  `storyos`, `deductionos` 4/4, all from 2026-09-11 and unactioned for eight days. Nothing new
  deserved a slot over those; the standing ones are the recommendation.
- **Found, not catalogued:** `C:/dev/Stream` holds one empty file (`apprentice_scroll.txt`), and
  `C:/dev/StreamerBot` is an installed Streamer.bot app (DLLs, WebView2 cache), not a repo. Inferred:
  William is setting up streaming. No codex entry written because there is nothing to track yet.
- **Sized next tasks** (each also in its project's "Next"): TimeServed and MCCamOp each need a
  `handoff.md` first (S, one short session each); MCCamOp v2.1 path-aware framing (L); everything
  under SkynetOS "Next" is still William-at-the-screen work, not agent work.

### 2026-09-19 17:20 note (second away-mode pass the same day, PLAN level)

Bash was denied again, so no `git log`/`git status` (repo state inferred from file listings). Found
**no change** since the 13:44 pass: same phantom slates (`root` 3/4, `minecraftos` 2/4, the other three
4/4), `C:/dev/Stream` still one empty file, no `handoff.md` yet in TimeServed, MCCamOp or LociBook. No
new phantoms and no codex edits: nothing new outranked the 11 standing recommendations. The
blocker is now William's decisions, not agent work; the list is in the 13:44 journal and the
1720 journal (`codex/journal/away-2026-09-19-1720.md`). Suggestion (inferred): if a third away pass
finds the same picture, the scheduler should skip PLAN-level away runs until a phantom is ticked or a
handoff changes, since each one spends usage to confirm nothing moved.

### 2026-09-13 note (superseded above, kept for the record)

**SkynetOS was not running again** (no control file at `%APPDATA%/SkynetOS/control.json`), same
blocker as the 2026-09-12 pass — every `board_*`/`phantom_*`/`mailbox_*` MCP tool refused. Two
away-mode passes in a row have landed with the program closed, so no phantom recommendations have
reached the board since 2026-09-11. If away-mode sessions are meant to leave board recommendations,
SkynetOS needs to be left running (or started on a schedule) before one begins — worth a decision
either way, not another silent no-op.

This pass otherwise audited the codex against each repo's real `CLAUDE.md`/handoff state (13
project files, plus `TheStalker`/`PaceKeeper`/`LociBook`/`MCCamOp`/`BitRunners`/`StackAssembler`/
`SkynetOS` itself read directly) and found **no drift** — every "Next" section already matches its
repo's current handoff, including `StackAssembler`'s and `BitRunners`' long multi-session handoffs,
which still top out at the same 2026-08-12 / 2026-07-12 entries the codex already cites. The prior
two away-mode passes (2026-09-11 evening, 2026-09-12) already did this coverage work; there was
nothing left this pass to close.

### 2026-09-12 note (superseded above, kept for the record)

Per `handoff.md` at the repo root, a second layer of uncommitted, unverified work has landed on
top of the 2026-09-11 overnight batch: **voice control, two-hand gesture cursor/zoom, and THE
MATRIX**, all built end to end and green on `npm run verify` (97 files, 1,529 tests), and **none
of it tried with a real microphone or camera yet**. The gesture recognizer itself was rebuilt from
geometry up the session before that (pose model, hand synthesis, MediaPipe GestureRecognizer) —
also unseen on camera. Nothing has been committed; William has not asked.

The single highest-priority next action is still the same shape as 2026-09-11's note, just with
more in the queue: restart SkynetOS and put both the new voice/gesture/MATRIX work (handoff.md
"What is next" items 0 and 0-earlier) and the still-unrun overnight-batch click-through list
(items 1a–1h: quick chat to the Face, the Fable countdown, the drive auditor, PROMPT → NODE,
Summon JARVIS, the corner prompt, phantoms, the journal note) in front of William. Until that
happens, treat all of it as "built, unverified" rather than "done."

Also still open: proving standing orders end-to-end with the Face's first real `standing:` brief
(item 2), William's five logged overhauls in "Known issues and requested overhauls" below
(rotation, node-editor layout, fonts, usage calibration, cross-machine usage ledger), and Remote
(M9) on a real iPhone (never tried outside this machine).

**This away-mode pass could not check any of it against the live board:** SkynetOS was not
running (no control file at `%APPDATA%/SkynetOS/control.json`), so every `board_*`/`phantom_*`/
`mailbox_*` MCP tool refused. No phantom recommendations were proposed this pass as a result —
see `codex/journal/away-2026-09-12-2128.md`.

### 2026-09-11 note (superseded above, kept for the record)

The single highest-priority next action was restarting SkynetOS and watching three overnight
batches of uncommitted work (forks A–Q) actually run on William's screen for the first time.
`npm run verify` was green (1,233 tests) and the work had been smoke-shot, but almost none of it
had been clicked by a human yet.

---

## M0 — Skeleton (½ day)
Electron + Vite + React + TS, `contextIsolation` on, typed IPC bridge, Pixi canvas mounted with nearest-neighbour and integer zoom, `npm run verify` wired (tsc + vitest + both validators), electron-builder NSIS config.

**Exit:** a window opens showing a tiled solder-mask substrate at 3x zoom, WASD pans it, nothing shimmers.

## M1 — Board data → pixels (2 days)
JSON Schema, board loader/validator, `BoardGraph`, static rendering of `store.repo`, `store.folder`, `note.silk`, and hand-routed traces. Selection, inspector panel, breadcrumb.

**Exit:** `board/root.board.json` renders as a recognizable board. Clicking a repo node opens that folder in Explorer. A malformed board file shows a clear error, not a blank screen.

## M2 — Rooms + auto-routing + procedural substrate (2 days) — **DONE 2026-09-09**
`drive.room` nodes, iris transition, nested boards, back navigation, minimap. Orthogonal trace auto-router. Seeded procedural substrate per room.

**Exit:** click MinecraftOS, descend, see four mod clusters, press Esc, come back. Traces route themselves when a node moves.

**Met.** Evidence from `npm run smoke`, which drives the built app with real key events:

```
descend: "SKYNETOS" -> "SKYNETOS/MINECRAFTOS"   changed=true
room HUD: 27 NODES / 15 TRACES / ROUTED 15
ascend:  back to "SKYNETOS"                     returned=true
[router] 7 auto-routed, 0 fell back      <- root
[router] 15 auto-routed, 0 fell back     <- inside MinecraftOS
[router] 7 auto-routed, 0 fell back      <- back at root
node drag moved 1 node(s): u1_jarvis 28,17 -> 32,19
[router] 7 auto-routed, 0 fell back      <- re-routed BECAUSE the node moved
```

All four mod clusters render as silkscreen zones. Zero traces fell back to the direct run on any
of the five boards. `test/router.test.ts` additionally proves, on the real board data, that no
routed trace cuts through a component it does not terminate at.

Done in this milestone: room descent and return with a navigation stack, the 8-step iris wipe,
per-room theming of the board *and* the DOM chrome, the A* auto-router with a turn penalty, and
the minimap with a live viewport box and click-to-jump.

Deliberately not done, and not blocking: **trace bundling** with a ribbon clamp (docs/01), and the
**palette-swap shader** (docs/02 Theme keys) — the shader has nothing to swap until an atlas
exists, so it belongs with M5's art rather than here. Room themes currently reach the board by
recolouring at build time, which is correct for geometry and placeholders.

## M3 — Agent nodes and real sessions (3 days) — **DONE 2026-09-09**, one part deferred
`agent.code`, SessionManager with all four launch modes, session id capture + `--resume`, session dock, `service.process`, embedded xterm tab.

**Exit:** clicking the `CC-STALKER` chip opens Windows Terminal in `C:/dev/TheStalker` with Claude Code resumed on that project's prior conversation. Closing and reclicking resumes the same session.

**Met, with one honest gap.** The resume mechanism is proved end to end through the real database:

```
first launch:  resumed=false  conversation=51059e3a  flag=--session-id
second launch: resumed=true   conversation=51059e3a  flag=--resume
SAME CONVERSATION ACROSS LAUNCHES: true
```

and on the NEXT run of the app, from a cold start, the first launch already read `51059e3a` back
out of `skynet.db` and used `--resume`. That is exactly "closing and reclicking resumes the same
session", across a full process restart.

The IPC guards were exercised through the real bridge too: `session:start` on a non-agent node,
`service:start` on a non-service node, and `resumeCommand` before any launch all refuse with a
legible message rather than throwing.

**What is NOT automated:** actually spawning `claude`. Doing that in a headless test would open a
terminal and start a real conversation in a real repo, consuming usage for a test nobody asked
for. The argument list, quoting, working directory and Windows-Terminal fallback are unit-tested
exactly (`test/sessions.test.ts`), and the spawn itself is three lines. **Clicking the chip once
is the remaining verification, and it is William's to make.**

**Deferred:** the `embedded` xterm tab. `node-pty` has no working node-gyp build on this machine,
nothing imports it, and the exit criterion does not need it — `popout` is the mode that matters.
The chip refuses `embedded` with a legible message rather than silently opening a popout instead.

## M4 — Files, artifacts, drag-out (2 days)
`file.document`, `file.exe`, `file.artifact` with glob resolution, chokidar watchers, `webContents.startDrag`, staleness detection, drop-in ingestion from Explorer.

**Exit:** the Stalker artifact cartridge shows `thestalker-0.4.2.jar · 11m ago`, and you can drag it from SkynetOS straight into your mods folder. The novel node opens the manuscript in Word.

## M5 — Life: telemetry, heat, animation, characters (3 days)
TelemetryBus, heat model, glow steps, packet sprites, the four agent states, occupant characters, activity feed, alerts + buzzer, PSU monitor.

**Exit:** run an agent for ten minutes; its chip warms to ~38°C SIM, its traces glow one step brighter, packets flow to the artifact when the jar rebuilds, and the room cools down over the next quarter hour.

## M6 — Edit Board mode (3 days)
Palette drawer, placement with snap + collision, node wizard with target verification, trace drawing, undo/redo, JSON diff preview, snapshots, templates, first-run repo scan, health check.

**Exit:** you add a fifth mod cluster — agent + repo + artifact + traces + CurseForge link — in under a minute, without touching a text editor, and the resulting git diff is clean and readable.

## M7 — JARVIS (4 days)
`skynet-mcp` server with the full tool surface, Codex scaffolding + FTS index, embedded claude.ai WebContentsView on `persist:jarvis`, headless Hands runner, board-diff approval flow, agent-edit policy per room.

**Exit:** you tell JARVIS "add a node for the TimeServed jar and wire it to its agent" and a reviewable diff appears; you accept; the board updates. `codex_search` returns real hits from your project files.

## M8 — Supervision + scheduling (2 days) — **scheduling part-done 2026-09-11**
`task.scheduled` nodes, the supervision loop with its hard limits, nightly journal + handoff generation, Windows toasts.

**Done:**
- a scheduler (`src/main/services/scheduler.ts`, rules in `packages/shared/schedule.ts`,
  five-field cron in `packages/shared/cron.ts`) that runs `task.scheduled` nodes while the app is
  open;
- catch-up once within `catchUpHours`, one run per slot, a daily cap, never elevated;
- `agent.run`, a fresh session on an agent with a brief;
- `journal.write`, the Obsidian journal note;
- MORNING MAINTENANCE (8 am: JARVIS Prime tidies, keeps this roadmap and advances one item);
- the nightly journal at 22:00;
- [x] **Windows toasts, 2026-09-23** (morning maintenance): `{"type":"notify","message":"…"}` shows an
  Electron `Notification` titled with the task's designator and name, so the deductionos `notify`
  task (T1, 19:00) now does what it says. Rules in `resolveTaskAction`/`planDispatch`, held by
  `test/schedule.test.ts` "reads a notify action as its message" and "shows a notify action as a
  toast". The toast itself is main-process (`scheduler.ts`) and **has not been seen on screen**: a
  dev copy borrows electron.exe's App User Model ID, which Windows may still file oddly. Press Run
  now on T1 after a restart to check.

**Not done:**
- the supervision loop over live sessions (docs/04), which needs headless `claude -p` sessions;
- `jarvis.headless` actions, kept but inert;
- the toast's `level` (`info` on T1) is read by nothing yet; an in-app copy in the notification
  centre would need a main→renderer push channel, which is a preload change and a restart.

**Exit:** leave two agents running, go to work, come back to a journal entry describing what each did, what JARVIS unblocked, and what needs your decision.

## M9 — Remote: SkynetOS from the iPhone — **R1–R3 built 2026-09-11, off by default; not yet tried on a real phone**
William: "remotely operate the program via my iphone as long as both my desktop and iphone has an internet connection and the program is already running." Then: "remotely controllable via a mac desktop, windows desktop, ipad, or iphone … would need to be able to remotely control a lot of the program's elements." Design and security model: `docs/08-REMOTE.md`.

**Built:**
- The desktop renderer itself, served to any browser by `remote-server.ts` (bound to 127.0.0.1) with a `window.skynet` shim that forwards every call over a WebSocket. Every device gets the whole board, not a cut-down view.
- The `REMOTE_METHODS` allowlist and the `remote` actor. Destructive commands and desktop dialogs are refused from a remote device.
- Pairing: a one-time code and QR code, valid for 5 minutes. Devices get 256-bit tokens, stored hashed and revocable. Repeated failures turn remote off. An audit log records every call.
- LOOK → REMOTE on the desktop: the switch, PAIR A DEVICE, the device list, and Tailscale detection with PUBLISH TO MY TAILNET behind a confirm.
- The compact layout for phones and tablets: bottom sheets, 44 px touch targets and safe areas. On the board: pinch to zoom, long-press for the menu, double-tap to open.

**Verified:**
- Unit tests and an integration test.
- The smoke run renders the board over the bridge in phone-sized and tablet-sized windows.

**State of this PC, read 2026-09-21:** Tailscale is installed and signed in, MagicDNS and HTTPS
certificates are on, William's iPhone is on the tailnet and
online, and nothing is published yet (`tailscale serve status`: no config). What is left is three
presses in LOOK → SYSTEM → REMOTE, all user-only: Allow remote devices, PUBLISH TO MY TAILNET, PAIR A
DEVICE. An iPad needs the Tailscale app and the same sign-in first.

**Sessions on the phone (2026-09-21):** an `agent.code` node set to "Reachable from my phone"
(`remoteControl`) starts with Claude Code's Remote Control, so the Claude app reads and drives it.
That covers R4's purpose without SkynetOS streaming a terminal. Built and unit-tested; not tried.

**The keyboard-side guide (2026-09-23):** `docs/guides/remote-setup-tailscale.md`, every button and
status line quoted from the code, section 0 the state of this PC that day. **Fixed the same day:** a
bad device token now counts toward the ten-in-ten-minutes lockout, as docs/07 and docs/08 always
said (`remote-server.ts`, `test/remote-server.test.ts` "turns remote off after ten wrong tokens in a
row"). Security path: William's eye wanted before it is relied on.

**Not yet:**
- A real iPhone over Tailscale.
- R4 as designed (sessions streamed to the phone by SkynetOS itself).
- R5 (a native wrapper).
- Deleting from the phone.
- The REMOTE panel in the Settings panel (`Ctrl+,`), which today shows System without it
  (`BoardLook.tsx:265`, `SettingsPanel.tsx:98`); and a token handoff for an iOS Home Screen web app,
  whose localStorage is separate from Safari's, so the icon will most likely ask to pair a second
  time (predicted, unverified).

**Exit:** on mobile data, summon JARVIS onto a node from the phone, watch the terminal open on the desktop, and read the away report while it works.

---

## Known issues and requested overhauls (logged 2026-09-11)

From William, in his words where it matters. Not scheduled yet; each one needs a slice of its own.

1. **The rotation widget does not rotate visual components.** The quarter-turn control in the node
   editor rotates `decor.part` atlas sprites and baked backdrops, but a component's drawn package
   (chip, drive, cartridge…) ignores it. Either rotate the placeholder art in `component-art.ts`
   (a pixel permutation, so exact) or hide the control on kinds it cannot affect. Hiding is the
   cheap honest fix; rotating is the real one.
   - [x] **Hidden on every kind it cannot turn** (2026-09-15). The control was only ever offered
     on `decor.part` and `decor.image` (`6bc6beb`); `test/node-fields.test.ts` "offers the rotation
     control only on kinds whose pixels it turns" now holds it there for every kind.
   - [ ] Rotating the component packages themselves, in `component-art.ts`.
2. **The node properties panel needs an intuitive, simpler layout.** "More elements need to be
   nested in dropdowns that have section headers so that the user can more quickly open a
   dropdown to navigate to a section." First pass done 2026-09-11: the editor groups its fields
   into collapsible sections (Binding, Session, Appearance, Text, Effects). Still wanted: fewer
   fields visible by default, and a search.
3. **More text styles, fonts and sizes.** "I want more font options and sizes — you can use the
   fonts in my TruthQuestRetro game." Board silkscreen is Departure Mono at 11/22 only, because
   only its exact sizes are pixel-clean. Each added font needs its own exact sizes found, a
   `font` field with a per-font size list, and a licence check even for William's own game assets.
   Check `C:/dev/TruthQuestRetro/content/` for the pixel fonts before choosing.
4. **Usage calibration.** "If it can be calibrated it should show an indicator (calibrate usage
   monitor) and the user can input information the program needs." First pass done 2026-09-11:
   see docs/DECISIONS.md for what the calibration takes and what it still cannot know.
   - [x] **Weekly pools** (2026-09-27): plan fixed at Max 20x, both weekly caps (ALL, FABLE) from
     William's claude.ai/usage readings, reset Monday 20:00 America/Denver, carried forward by local
     usage between readings. `packages/shared/usage-week.ts`; DECISIONS 2026-09-27. Not yet seen
     on screen: the running instance predates it.
5. **Usage across machines.** Claude's limits are per ACCOUNT; each SkynetOS sees only its own
   machine's transcripts. On 2026-09-11 the one recorded five-hour limit hit (2026-09-08) had no
   local usage in its window at all: the work that reached it ran on another desktop. Every meter
   figure is this machine's share. The fix is a small per-machine ledger of hourly weighted totals
   that the other machines read and add in. The repo is the obvious transport, but it is public,
   so the ledger should go somewhere private (a synced folder William chooses), not `codex/`.
6. **Away (sleep) mode.** Built 2026-09-11. It is not yet seen on screen, and no real away run has
   been started: a run spends usage. What remains:
   - watch one real `plan` run end to end;
   - check that the `Edit(SkynetOS/codex/**)` allow rules match on Windows paths as intended;
   - decide whether away should also pause couriers and effects;
   - let the report open the journal note in Obsidian.
   See docs/DECISIONS.md "Away mode".

Found by morning maintenance, not fixed (2026-09-15):

7. **FIXED 2026-09-26** (performance pass, fork K): `useChromeLayout` measures on ResizeObserver,
   MutationObserver and store changes, coalesced to one rAF; the layout audit ran 58 states with 0
   overlaps and 0 off-screen after the change. As logged:
   **The chrome re-measures itself every 400 ms** (`src/renderer/ui/useChromeLayout.ts`, the
   `setInterval(soon, 400)`). Each tick reads `scrollWidth` on the HUD and help, which forces a
   layout, and `samePlan` then discards the result almost every time. A `ResizeObserver` on the
   breadcrumb, HUD and help, plus the existing `resize` listener, would do the same work only when
   something changed. Small, but it touches the planner every panel depends on, so it wants a
   layout-audit run (`npm run smoke:shots`) beside it, not an unattended pass.
8. **Exports nobody imports** in `packages/shared/`: `MAX_LOOKBACK_MS` (cron.ts), `FACE_BRIEF_REL`
   (face-brief.ts), `FRAME_BLURB` (frames.ts), `MATRIX_KINDS` and `hashString` (matrix.ts),
   `FABLE_MODEL` and `OPUS_MODEL` (model-availability.ts), `OBSIDIAN_TAG` and `styleTag`
   (obsidian.ts), `TILE_MIN_PX` and `clampLookNumber` (look.ts), `angleBetween` and `DEFAULT_HFOV`
   (hand-geometry.ts), `AVATAR_DOCK_GAP` and `SPEAKING_WINDOW_MS` (avatar-window.ts). Some are used
   inside their own file and only the `export` is spare; some may be dead. Each needs a reader to
   say which before it goes, and `ema` (adaptive.ts) went on 2026-09-15 as the one that was plainly
   dead.
   - [x] **Each one read, 2026-09-19.** Fourteen of the fifteen are live inside their own file, and
     several are the default of an exported function's parameter (`AVATAR_DOCK_GAP`,
     `SPEAKING_WINDOW_MS`, `FACE_BRIEF_REL`, `DEFAULT_HFOV`), so the `export` is an honest part of
     the API and stays. The fifteenth, `FRAME_BLURB`, had no reader at all: it was written "for the
     editor's tooltip" and the editor never showed it. It does now (`optionHelp` in
     `packages/shared/node-fields.ts`, held by `test/node-fields.test.ts` "says what each frame
     does"). Evidence: a word-boundary count of every `export` in `packages/shared/` across
     `packages/`, `src/`, `test/` and `tools/`, 556 names.
   - [x] **`REMOTE_DEFAULT_PORT` has its reader, 2026-09-19.** The same count found three names
     the 2026-09-15 list missed, declared and never mentioned again. This one was the port 47821
     written twice, once as the constant and once as a literal in `src/main/services/settings.ts`,
     which now imports it. `npm run verify` green.
   - [ ] **Two left, each William's call:** `isChannel` (`packages/shared/ipc.ts:942`), the unused
     sibling of `isAgentMethod` and `isRemoteMethod`; and `FEATURE_NAMES`
     (`packages/shared/pose-model.ts:62`), six labels for the pose feature vector that nothing
     prints. The gesture monitor could show them beside the probabilities, or they go.

Found by morning maintenance, not fixed (2026-09-19):

9. **FIXED 2026-09-21** (`DeviceStore.revoke` never throws and records `lastRevokeError`;
   `revokeDevice` disconnects in a `finally` and reports the unsaved list; the REMOTE panel shows it;
   `test/remote-devices.test.ts` "revokes in memory even when the list cannot be saved"). As logged:
   **A failed save leaves a revoked device half revoked** (`src/main/services/remote.ts:214`,
   `revokeDevice`, with `DeviceStore.revoke` in `src/main/services/remote-devices.ts:77`). The store
   drops the device from memory, then writes the file; if the write throws, `revokeDevice` throws
   before `server?.disconnect(id)`. The device's open socket stays up, and because
   `remote-devices.json` still lists it, its token works again after the next restart. The fix is
   small (disconnect first, and restore the in-memory list or report when the write fails), but it
   is the security path of docs/07 "Remote devices", so it wants William's eye and a test in
   `test/remote-devices.test.ts`, not an unattended edit. Since 2026-09-19 the panel at least says
   so when the call rejects, where before it said nothing.
10. **No renderer component can be unit-tested.** `vitest.config.ts` runs `environment: 'node'`
    and there is no DOM library in the repo, so a fix inside a `.tsx` handler (the REMOTE panel's
    on 2026-09-19, the drag badges' rAF placement on 2026-09-15) is proved only by typecheck and by
    eye. Adding jsdom or happy-dom is a new dependency, which a maintenance run may not add. Until
    then the rule that has worked: move the logic into a pure helper in `packages/shared/` or
    beside the component, and test that.

Found by morning maintenance, not fixed (2026-09-23). All renderer, so none has a unit test (10):

11. **FIXED 2026-09-26** (morning maintenance): `mail` starts `null`, `refresh` keeps a failed read
    as `readError`, and the list shows READING codex/mailbox/…, then COULD NOT READ codex/mailbox/
    with the reason and how to retry, before it ever says NOTHING WAITING; the gesture catalogue got
    the same two states in place of "No gestures yet." while `library` was still `null`. No test
    (renderer, item 10); `npm run verify` green. As logged: **The mailbox says "NOTHING WAITING."
    before it has read anything, and when the read fails**
    (`src/renderer/ui/Mailbox.tsx`, `refresh` at line 34, the list at line 136). `mail` starts as
    `[]` and `refresh` has no catch. Start it `null`, keep the failure, and render READING… or
    COULD NOT READ codex/mailbox/ before the empty message. Same shape in
    `src/renderer/ui/GestureCatalogue.tsx` line 192: "No gestures yet." while `library` is still
    `null`, though built-in gestures always exist.
12. **FIXED 2026-09-26** (`Mailbox.tsx` `copy`, the `AboutBox` shape: a clipboard write that throws
    now toasts COULD NOT REACH THE CLIPBOARD and names the file to copy by hand). As logged:
    **"Copy for the Face" has no failure path** (`Mailbox.tsx` line 73). A clipboard write that
    throws is uncaught and the panel says nothing. `AboutBox.tsx` lines 71–78 already handle the
    same call; copy that.
13. **FIXED 2026-09-26** (UX pass, fork M): on `ok:false` the inputs reset from `status` and the
    toast says the old values are back. As logged: **A failed away-mode save leaves the typed
    value on screen** (`src/renderer/ui/AwayScreen.tsx` lines 331–334). On `ok: false` the After
    minutes and Model inputs keep what was typed, so it looks saved.
14. **FIXED 2026-09-26** (`chipTitle` in `packages/shared/ui-copy.ts`, `test/ui-copy.test.ts`). As
    logged: **The MANUAL chip's tooltip drops its instruction when manual control has failed**
    (`src/renderer/App.tsx` lines 466–474).
15. **FIXED 2026-09-26** (`failureLine` in `packages/shared/ui-copy.ts`; all six sites plus
    `FableCores.tsx:84`, which the list missed). As logged: **Bare fallbacks.** `'COULD NOT SAVE'`,
    `'could not stop'`, `'NO CODE'` appear when `result.error` is missing: `useBoardStore.ts` 844
    and 857, `GestureCatalogue.tsx` 107, `PlanDialog.tsx` 56, `RemotePanel.tsx` 74,
    `DragBadges.tsx` 138.
    The same pass gave every panel one title strip (`PanelHead.tsx`), one status box
    (`StateBox.tsx`), a 2 px signal focus ring on every control, and `prefers-reduced-motion` for
    the chrome. Left for another pass: the explorer window's own Win-3.1 strip, the vision-train
    wizard, and a control-by-control tooltip audit.
16. **FIXED 2026-09-26** (morning maintenance's roadmap step: the five words changed, nothing else;
    `npm run verify` green, 113 files, 1,751 tests). The `suffixSize()` ternary that returns 11 both
    ways is left as it is: it is behaviour, and the header comment above it explains the choice.
    As logged: **Five comments name things that do not exist** (found 2026-09-23, after the run's
    bound; each a one-word fix): `src/main/services/shell-opener.ts:279` says `trusted()`, the function is
    `trustedByUser()`; `packages/shared/vision.ts:7` says `src/renderer/vision.tsx`, the file is
    `vision.ts`; `src/main/services/watchers.ts:46` says `test/watchers.test.ts`, the tests are in
    `test/artifacts.test.ts`; `packages/shared/room-title.ts:18` says `SUFFIX_SIZE`, it is
    `suffixSize()`, whose ternary at line 48 returns 11 both ways; `packages/shared/usage.ts:20` says
    `remainingTime`, the field is `remainingHours`.
17. **FIXED 2026-09-26** (`packages/shared/id-slug.ts` `idSlug`, imported by all three;
    `normaliseRoot` in `settings.ts` is now `normalisePath` under its old name, and
    `session-manager.ts` no longer pre-replaces the backslashes it was about to replace. Test:
    `test/id-slug.test.ts`, 4 cases, the last holding that a phantom id and a node id are built from
    the same slug). As logged: **The same helper three times.** The id slug
    (`name.toLowerCase().replace(/[^a-z0-9]+/g, '_')…`)
    is in `packages/shared/phantoms.ts:177`, `src/main/services/ingest.ts:32` and
    `src/main/services/node-factory.ts:63`; and `normaliseRoot` (`settings.ts:430`) has the same body
    as `normalisePath` (`packages/shared/usage.ts:290`), with `session-manager.ts:95` replacing
    backslashes once more before calling it. One export each, imported by the rest.
18. **Exports "for tests" that no test uses**, and eight more with no reader at all, in
    `src/main/services/`: `resetHistory` (command-bus.ts:513), `clearDispatchHistory`
    (mail-dispatch.ts:183), `clearWhichCache` (which.ts:73), `smokeServerCount` (remote.ts:287);
    then `chatWindowOpen`, `conversationMtime`, `sessionsForNode`, `reloadGestureStore`,
    `listArchive`, `serviceFor`, `briefingActive`, `reloadSettings`. Removing code is William's
    call (docs/07); the alternative is the test each comment promises. Also `test/layout.test.ts:74`
    and `:82` return silently when a MinecraftOS node is missing, so a board edit could leave them
    asserting nothing; `expect(zone).toBeDefined()` would hold them.
    - [x] **The two layout tests now fail when their node is gone** (2026-09-26): each `return`
      became a `throw` that names the node. The twelve exports are still William's call.
    - [x] **`clearWhichCache` has the test its comment promised** (2026-10-03, morning
      maintenance's roadmap step): `test/which.test.ts`, 6 cases against real directories on a PATH
      the test sets and puts back. It is also the first test `which()` itself has had: any case,
      first PATH directory wins, an unreadable or empty entry is skipped, a quoted entry is read, a
      miss is null, and a remembered miss stands until `clearWhichCache()`. `npm run verify` green,
      154 files, 2,387 tests. Eleven exports left, still William's call.

Found by morning maintenance, not fixed (2026-09-26):

19. **FIXED 2026-10-29.** `test/watch-plan.test.ts` "survives `gradlew clean`" tripped its 8 s deadline once in six lone
    runs of `npm run verify` on 2026-09-26 (`reasons` was still `[]` at line 151; the rerun passed
    in 3.1 s). The handoff's landmine said it fails only when three verifies run at once; it does not.
    - 2026-10-03: no trip in six lone runs of `npm run verify` that day. Still open; six clean
      runs do not settle a one-in-six fault.
    - 2026-10-29: red again on the morning run's first verify, and the cause found: `watchBoard`
      returned before chokidar had opened a handle, and a directory deleted in that window is never
      reported (chokidar swallows the ENOENT). Neither offered fix would have helped: the wait was
      not slow but infinite. `src/main/services/watchers.ts` `watchBoard` now resolves on chokidar's
      `ready` (bounded 2 s). Evidence: the new test "sees a deletion made the instant watchBoard
      resolves" in `test/watch-plan.test.ts`, which failed on every run before the change; three full
      verifies green after (154 files, 2,394 tests). docs/DECISIONS.md 2026-10-29.

Found by morning maintenance (2026-10-03):

20. **FIXED 2026-10-03.** `src/renderer/ui/useVisibleInterval.ts` was written in the 2026-09-26
    audit to stop the panels polling in a minimised or hidden window, and nothing imported it: every
    poll its header listed still ran unseen. Now used by `UsageMeter.tsx` (20 s, a scan of every
    conversation file), `FinanceBlock.tsx` and `ScheduleBlock.tsx` (30 s) and `RemotePanel.tsx`
    (4 s); each still reads once on mount, and once at the moment the window is shown again. The
    hook's behaviour is now `startVisibleInterval`, a plain function, held by
    `test/visible-interval.test.ts` (6 cases, fake timers). Not seen on screen.
21. **FIXED 2026-10-03.** `src/renderer/ui/UsageMeter.tsx`: a `usage:summary` call that REJECTED
    (main threw, or a phone's socket dropped) left no meter and no word, with an unhandled
    rejection. Before the first good read it now shows USAGE with the reason and IT TRIES AGAIN
    EVERY 20 S. After a good read a failed poll keeps the last figures. No test (renderer, item 10);
    `npm run verify` green. Not seen on screen.
22. **FIXED 2026-11-12** (morning maintenance's roadmap step). All four timers now go through
    `useVisibleInterval`: `App.tsx` (`refreshUsageRoutes`, 30 s, catches up when shown),
    `FableCores.tsx` (`pull`, 15 s, catches up), `CalendarBlock.tsx` (the clock tick, 60 s) and
    `JarvisDock.tsx` (the quote, 24 s, `runOnVisible: false` so a line does not change the instant
    the window comes back). The hook's behaviour is held by `test/visible-interval.test.ts`; the
    four call sites have no test (renderer, item 10). `npm run verify` green, 172 files, 2,782
    tests. Not seen on screen. As logged: **Four more timers run while the window is hidden.**
    `src/renderer/App.tsx:206` (`refreshUsageRoutes` every 30 s: a second scan of every
    conversation file, feeding couriers nobody can see), `src/renderer/ui/FableCores.tsx:64`
    (15 s), `src/renderer/ui/CalendarBlock.tsx:43` (60 s) and `src/renderer/ui/JarvisDock.tsx:93`
    (the quote, every 24 s). Each is a one-line move to `useVisibleInterval`. App.tsx first: it is
    the costly one.

    The laptop's record of the same item, kept whole at the merge of 2026-11-30 (each machine
    fixed it before it had the other's commit):
    **FIXED 2026-10-30** (morning maintenance's roadmap step). All four are on `useVisibleInterval`:
    `App.tsx` (`refreshUsageRoutes`, 30 s, catches up on show), `FableCores.tsx` (15 s, plus one read
    on mount), `CalendarBlock.tsx` (the minute tick) and `JarvisDock.tsx` (the quote, 24 s, with
    `runOnVisible: false` so the line on screen is not swapped the instant the window is looked at).
    No new test: the hook's behaviour is already held by `test/visible-interval.test.ts`; the four
    files are renderer (item 10). `npm run verify` green, 154 files, 2,394 tests. Not seen on screen.
    As logged: **Four more timers run while the window is hidden.** `src/renderer/App.tsx:206`
    (`refreshUsageRoutes` every 30 s: a second scan of every conversation file, feeding couriers
    nobody can see), `src/renderer/ui/FableCores.tsx:64` (15 s), `src/renderer/ui/CalendarBlock.tsx:43`
    (60 s) and `src/renderer/ui/JarvisDock.tsx:93` (the quote, every 24 s). Each is a one-line move
    to `useVisibleInterval`. App.tsx first: it is the costly one.
23. **FIXED 2026-11-12** (morning maintenance). `CalendarBlock.tsx`: a failed read is asked again
    every 30 s while the pane is visible, and the warn state says IT TRIES AGAIN EVERY 30 S; a good
    read is still kept current by main's push alone. `FableCores.tsx` `pull`: a rejection keeps the
    last answer and the next poll asks again. `AwayScreen.tsx`: the first `away:status` read toasts
    COULD NOT READ AWAY MODE on rejection; a failed `away:wake` drops to the report view and toasts
    COULD NOT WAKE with the Esc hint, so the away screen can no longer stay up in silence;
    `AwaySettings` shows the failure line in place of a "Reading…" that never ended. No test
    (renderer, item 10); `npm run verify` green. Not seen on screen. As logged: **Reads with no
    failure path.** `src/renderer/ui/CalendarBlock.tsx:55` says COULD NOT READ THE CALENDAR and
    the reason, but reads only once, so it stays wrong until main pushes or the inspector is
    reopened, and does not say so. `src/renderer/ui/AwayScreen.tsx:205`, `:239` and `:323` and
    `src/renderer/ui/FableCores.tsx:59` call `.then` with no `.catch`: a rejection is unhandled
    and the panel shows nothing.

    The laptop's record of the same item, kept whole at the merge of 2026-11-30 (each machine
    fixed it before it had the other's commit):
    **FIXED 2026-10-30** (morning maintenance). `CalendarBlock.tsx` reads again on its minute tick
    while the last read failed and says IT TRIES AGAIN EVERY 60 S under the reason. `AwayScreen.tsx`:
    the first `away:status` read toasts its failure; `away:wake` falling over still drops the screen
    to the report (every key was being swallowed behind it) and toasts; `AwaySettings` shows COULD NOT
    READ THE AWAY STATE in place of a permanent "Reading…"; Shift+Z and the Sleep now button share
    one `sleepNow` helper whose refusal and rejection both reach the toast. `FableCores.tsx`: a failed
    poll keeps the last state and puts the reason in the note. No test (renderer, item 10); `npm run
    verify` green. Not seen on screen. As logged: **Reads with no failure path.**
    `src/renderer/ui/CalendarBlock.tsx:55` says COULD NOT READ THE
    CALENDAR and the reason, but reads only once, so it stays wrong until main pushes or the
    inspector is reopened, and does not say so. `src/renderer/ui/AwayScreen.tsx:205`, `:239` and
    `:323` and `src/renderer/ui/FableCores.tsx:59` call `.then` with no `.catch`: a rejection is
    unhandled and the panel shows nothing.

    As merged, 2026-11-30 (two implementations of one fix; `docs/DECISIONS.md` of that date):
    `CalendarBlock.tsx` is the PC's (a failed read is asked again every 30 s, on its own
    `useVisibleInterval`); `FableCores.tsx` `pull` keeps the last answer, as both did, and puts
    the reason in the note, as the laptop's did; `AwayScreen.tsx` has the PC's three catches and
    their wording, and the laptop's `sleepNow` helper for Shift+Z and the Sleep now button;
    `App.tsx` and `JarvisDock.tsx` were the same code on both.
24. **FIXED 2026-10-03.** `test/explorer.test.ts` "refuses a junction whose real path leaves the
    root" returned silently when no junction could be made, so it could pass on nothing. It now
    calls `ctx.skip()`, and such a machine reports 1 skipped rather than 1 passed. On this PC the
    junction is made and the test runs (16 passed, 0 skipped); the skip path itself was read in the
    installed vitest 2.1.9 runner, not run.

**Merge note, 2026-11-30.** The laptop and the PC each numbered on from 24 without the other's
commit, so 25 and 26 exist twice below. Nothing was renumbered, because each machine's own log
entries cite its own numbers: the laptop's morning maintenance of 2026-10-30 (`docs/DECISIONS.md`,
`handoff.md`, the mailbox) means the pair directly below by "roadmap 25" and "roadmap 26"; the
PC's entries from 2026-11-12 on, and `headless-claude.ts`, `test/headless-oneshot.test.ts` and
`App.tsx`, mean the PC's 25 to 29 after them. Of the five sites in the laptop's 25, as read in
the merged tree: `App.tsx` (`display:info`) is the PC's 27, `DragBadges.tsx` and `Explorer.tsx`
are the PC's 29, `BoardLook.tsx` (`mosaic:boardTile`) has its `.catch`, and
`CommandPalette.tsx:166` (`away:sleepNow`) was still a bare `.then` at the merge; **it is not now**:
`c03f43a` (wave 2) made it `run: () => void sleepNow(s.toast)`, the exported helper from
`AwayScreen.tsx` (import at line 10, call at line 167, read 2026-12-05). The laptop's 25 is closed
on all five sites. The laptop's 26 still stands.

Found by morning maintenance, not fixed (2026-10-30):

25. **Five more `.then` calls with no `.catch`**, the same shape as item 23, found by a grep after
    the run's bound: `src/renderer/ui/CommandPalette.tsx:166` (`away:sleepNow` from the palette; the
    `sleepNow` helper in `AwayScreen.tsx` does it right and could be exported), `src/renderer/App.tsx:268`
    (`display:info` at boot: a rejection leaves the UI scale at its default with no word),
    `src/renderer/ui/BoardLook.tsx:91` (`mosaic:boardTile`: the tile note never arrives),
    `src/renderer/ui/DragBadges.tsx:138` and `src/renderer/ui/Explorer.tsx:316` (the two drag starts:
    a refusal is toasted, a rejection is not). One line each. Renderer, so no test (item 10).
26. **FIXED 2026-12-05.** With no status yet and a note from a failed read, FableCores draws a
    `FABLE 5.1 CORES: UNKNOWN` box with the note (`test/fable-cores-view.test.ts`, source-held: the
    suite has no DOM). As logged: **`FableCores` is invisible until its first good read.** `src/renderer/ui/FableCores.tsx` returns
    `null` while `status` is null, so if the very first `models:status` call rejects, the note set by
    the catch (item 23) has nowhere to be drawn and the meter simply lacks the Fable line until a poll
    succeeds. A one-line state box in that gap, as `UsageMeter.tsx` does before its first read, would
    say so.

Found by morning maintenance (2026-11-12):

25. **The hologram's `standby` branches are guards, not paths.** `src/renderer/hologram/TurnStrip.tsx`
    (`micStandby`, the dim dot) and `HoloCaption.tsx:209` read `turn.mic === 'standby'`, but
    `reportMic` in `src/main/services/turn.ts:121` maps `standby` to `micClosed` before any
    `turn:state` leaves main, so the word never arrives and the dot is never drawn (the 2026-11-12
    review left them as harmless). The comments now say so. Either the mapping moves to the window
    (then the dot shows while the pre-roll ring is armed, which is information) or the branches
    go; William's call, since it decides what the strip shows while voice is on and idle.
26. **FIXED 2026-11-13** (morning maintenance's roadmap step). `once` is `oneShotClaude`,
    exported; its children are tracked in a `Set` until `close`, `killOneShotClaude` kills what is
    still there, and the quit hook (`hookQuit`, shared with the warm path, installed by whichever
    process comes first) runs it beside `stopWarmClaude(true)`. Held by
    `test/headless-oneshot.test.ts` (3 cases, a real spawn with node standing in for claude).
    `npm run verify` green, 173 files, 2,785 tests. As logged: **One-shot fallback `claude -p`
    processes are untracked at quit** (`src/main/services/headless-claude.ts`, the path taken when
    the warm process is unavailable; named by the 2026-11-12 review, predates the warm-process
    wave). A quit mid-reply leaves the child to end on its own. Not touched by a maintenance run:
    it is process lifetime in main, and wants a test with a real spawn.

Found by morning maintenance (2026-11-13):

27. **FIXED 2026-11-14** (morning maintenance's roadmap step). `App.tsx`: a rejected
    `display:info` toasts COULD NOT READ THE DISPLAY SCALE — THE CHROME STAYS AT 1X; SET UI SCALE
    IN LOOK OR SETTINGS (CTRL+,) through `failureLine`; the store's defaults (factor 1, `auto`)
    already draw the chrome at 1x, so the line says what is on screen and where the override is.
    The three `mosaic:*` chains in `BoardCanvas.tsx` were read: all three already end in a
    `.catch` (1476 and 1710 warn to the console, 2291 refuses with a toast), so nothing to do
    there. No test (renderer, item 10); `npm run verify` green, 173 files, 2,785 tests. Not seen
    on screen. As logged: **`display:info` has no failure path** (`src/renderer/App.tsx:268`).
    The one read of the OS scale factor and the saved UI scale is a `.then` with no `.catch`: a
    rejection is unhandled and the chrome stays at 1x with no word.
28. **CRLF in the working copy** while git normalises to LF: `src/renderer/store/useBoardStore.ts`
    (found 2026-11-13), and `src/renderer/App.tsx` and `src/renderer/ui/useGesture.ts` (found
    2026-11-14, already CRLF before that run's edits). Every edit to one of them makes git print
    "CRLF will be replaced by LF the next time Git touches it". Harmless until a diff of the whole
    file appears in a commit; `git add --renormalize` on those three files, when William next
    commits, puts it right.

Found by morning maintenance (2026-11-14), fixed the same run:

29. **FIXED 2026-11-14.** Three more renderer chains with no `.catch`, each a rejection that was an
    unhandled rejection in the console and nothing on screen: `src/renderer/ui/DragBadges.tsx:138`
    (`drag:startFile`) and `src/renderer/ui/Explorer.tsx:316` (`explorer:drag`) now give a rejected
    call the same line a refused one gets, and the explorer's bare `?? 'COULD NOT START THE DRAG'`
    (item 15's shape, missed by that list) goes through `failureLine` with PRESS ENTER TO OPEN IT
    INSTEAD; `src/renderer/ui/useGesture.ts:268` (`sayAndAct` for a trained gesture) toasts the
    gesture's name with the error and TRY IT AGAIN, OR SAY IT, so a thrown action no longer reads as
    the camera not seeing him. Every other `.then` in `src/renderer/` was checked for a `.catch` this
    run (a grep of 31 sites); these were the last three bare ones. No test (renderer, item 10).

Found by morning maintenance (2026-12-05), not fixed:

30. **MITIGATED 2026-12-05: two lanes.** `npm test` runs every file but `TIMING_FILES`
    (vitest.config.ts: the four review files, `workbench-cards`, `workbench-orbits`, `vault-matrix`)
    in parallel, then `npm run test:timing` runs those one file at a time; no floor was loosened.
    First run, machine quiet: 6,140 passed in the parallel lane (32 s), 186 in the timing lane
    (100 s), 134 s in all. Held by `test/test-lanes.test.ts`. Load from OTHER programs (a stockfish
    pool at 100 %) can still fail the timing lane: that is a busy machine, not a test bug.
    As logged: **Four review tests fail under load and pass alone.** `npm run verify` on arrival was red: 3
    files, 4 tests, 5,885 passed. `test/review3-hooks.test.ts:262` (`sent` 500, wants > 1000 in a
    pipelined flood), `test/review4-hooks.test.ts:311` and `:396` (real hooks sent in a 3 s
    sustained flood: 19 and 10, want ≥ 20), `test/review3-typing.test.ts:502` (`sendToAgent`
    answered `TYPED, NOT SENT` where `{ ok: true }` was expected: a late look, the review 4 rule
    that a timer waking more than 25 ms late does not count). The three files alone: 71 of 71 in
    23 s. The machine at the time: OBS live since 09:57 (the Saturday morning cast), five other
    `claude` sessions, a `python` process with 110,000 CPU-seconds behind it, CPU 39 % at the sample.
    Same shape as the handoff's `watch-plan` and `workbench-orbits` note. Every one of the four is
    a throughput or timing floor written by a security review, so loosening is not the fix; the
    choice (a load-aware floor, a serial pool for these files in `vitest.config.ts`, or accept that
    verify needs a quiet machine) is William's. Until then: a red verify whose only failures are
    in `review3-*`/`review4-*` with these four names, and which passes the files alone, is load.
    Not fixed, and the full verify was NOT re-run: it costs 45 s of every core while he is on air.
    **Seen again 2026-12-05, 15:00 to 15:14, after the day's five features (6,321 tests):** two
    verifies, red both times and only in timing and memory floors: 26 then 14 tests, in
    `review3-hooks`, `review3-typing`, `review4-hooks`, `review4-typing` (most of its F4 cases, the
    late-look `TYPED, NOT SENT`) and once `workbench-cards` "laying out a card allocates nothing"
    (heap 3.9 MB against 96 KB: a collection landing mid-measure). Alone: the four review files 113 of
    113, `workbench-cards` 22 of 22. A run of every test but the vault-linking files minutes earlier
    had one failure (`review4-typing` F4). CPU read 73 % with SkynetOS, Discord, Stream Deck, Firefox
    and four `claude` sessions up. The count of failures grows with load, so a serial pool for the
    `review*` files is the likeliest cure; still his choice.
    **And at 16:30 the same day, before the day's commit (6,326 tests):** verify red in 4 files, 23
    tests: the same three review files (`TYPED, NOT SENT` late looks, hook floods short) and, new,
    `test/vault-matrix.test.ts` (two cases that scan a repo on disk: 5 s timeout). The whole
    machine at 100 % CPU, 20 of 20 logical cores, from a pool of `stockfish` engines (another repo's
    chess work), not from SkynetOS. Alone, under that same load, `vault-matrix` passed 20 of 20 and
    the review files still failed; the same four files passed 113 of 113 at 16:00, before the load,
    with only renderer, docs and matrix-raster changes since. Committed on that evidence. When it is
    built, the serial pool should take `vault-matrix`'s disk cases too.

---

## M10 — The installed program — **first installer built 2026-09-21, not yet installed by William**
William: "building skynetOS into an Exe / self contained program I can pin to my taskbar ... ensure
the workflow for updates to the program are also put into place." Design and workflow:
`docs/09-RELEASE.md`. Security rows: docs/07 "Program updates".

**Built:**
- The program and the data are separate. An install never reads boards from its own folder; its
  home is the repo on a machine that has it (`packages/shared/home.ts`, `services/home.ts`).
- `npm run pack`, `dist`, `release`, `install:local`, `release:publish`. A pixel icon drawn by
  `tools/make-icon.mjs`. `build-info.json` in every install. `release/SkynetOS-0.1.0-x64.exe`.
- Updates from GitHub Releases through electron-updater, installed on close, per user, no
  administrator prompt. ABOUT shows the build, the data home and the update state.
- Start with Windows points at the exe when pressed in the installed copy.
- Manual control's MediaPipe files ship as program resources, and the vision page is served out
  of `app.asar`.

**Verified:** the packed exe, through the smoke harness, beside a live dev copy: home
`C:/dev/SkynetOS (built-from)`, all five boards, the full screenshot set.

**Not yet:**
- William running the installer, pinning it, and reading ABOUT.
- An update over an older install; an update from a real GitHub release (`npm run release:publish`
  is William's to run).
- Voice and manual control from the installed copy.
- Code signing. Until then SmartScreen warns once, and updates are checked by hash, not publisher.

**Exit:** SkynetOS on the taskbar; `npm run release` then one command updates it; the other desktop
updates itself from a published release; no board edit is ever lost to an update.

## M11 — FinanceOS — **room and ledger backend built 2026-09-23, no real numbers yet**
William: "a new OS room called FinanceOS, within which I will link the websites for my financial
institutions … a finance monitoring system that shows … meters that depict my bank balances and
credit card bill, things like spending and earning rate, critical messages like bills unpaid, and …
a location for me to work with you to develop ways to make money and curb my debt which is growing."

- [x] **FinanceOS room, ledger model, report tool and inspector meters** (2026-09-23;
  `test/finance.test.ts` 32 cases, `board/financeos/room.board.json` 27 nodes, D5 on root). Every
  figure comes from `private/finance/report.json`; nothing reads a bank. The room's theme is
  graphite with a cyan signal (`palette.ts`, docs/02). Not seen on screen.
- [ ] **A `monitor.finance` node kind** that draws the account meters on the board face, as
  `monitor.system` draws the PSU. The inspector block on the LEDGER node (`FinanceBlock.tsx`) is
  the interim, and is untested (item 10).
- [ ] **Live data.** Plaid or another aggregator is a paid dependency and a credential store; CSV
  export into `private/finance/imports/` is the chosen path until William asks otherwise. The
  institution links J1–J4 are provisional until he fills them; the mail survey's candidates are in
  `private/finance/institutions.md`.
- [ ] **William's first numbers:** copy `ledger.template.json` to `ledger.json`, replace every
  number, `npm run finance:report`, select LEDGER. Then tick Enabled on T1 (weekly review, Sunday
  18:00) and T2 (BILLS DUE toast, Monday 09:00) when wanted.

**Exit:** open FinanceOS and know, without clicking, what is due this week, what is owed, and
whether the month is running ahead or behind.

## M12 — Mail: one hub, an urgency scale, a daily digest — **designed 2026-09-23, nothing scheduled yet**
William: "connect you to read and manage my email inboxes … sort through all past emails … categorize
incoming emails and create an urgency scale … an all-around inbox I can link all accounts to."
Design: `docs/10-EMAIL.md` (Gmail as the hub, the other accounts forwarded in). Rules and the scale:
`codex/briefs/email-triage.md` (P0 NOW · P1 THIS WEEK · P2 LATER · P3 NOISE; nine categories; label
and digest unattended, everything else his click).

**Done 2026-09-23:** a read-only survey of the Gmail inbox (in `private/email/`, never in the repo):
about 10,000 threads, read to zero, roughly nine tenths promotions and notifications, 1 P0, 11 P1 and
5 P2 items found; the financial senders it reveals, for the FinanceOS room.

**Blocked, William's side, in order:**
1. Re-authorise the Gmail connector with the modify scope (docs/10 step 8); today `create_label`
   answers "Insufficient scope", so no label exists and the 26-thread plan in `private/email/` waits.
2. Forward the hotmail account (and any other) into Gmail (docs/10 steps 1–7).
3. Confirm that a session SkynetOS launches on a chip carries the Gmail connector (`claude mcp list`
   inside one); until then the 07:30 `task.scheduled` in the brief cannot be placed honestly.

**Exit:** a morning digest in the notification centre naming what needs him, and nothing in his
inbox older than a week that he has not decided about.

## M13 — JARVIS Voice: the hologram, speech, voice profiles, desktop control — **slice 1 built 2026-09-24, unseen**
William: "a launch-on-boot fully voice controlled mini program … open after effects on one and
firefox on two … see it move the mouse … a small square window … a blue hologram … talk back … a
'train' button … agentic." Then: his own voice as the dataset. Design: `docs/11-JARVIS-VOICE.md`.
Rules: docs/07 § JARVIS Voice.

- [x] **M13.1 The window, speech, the recorder, desktop commands by rule** (2026-09-24). Evidence:
  `test/hologram.test.ts` (11), `test/speech.test.ts` (14), `test/desktop.test.ts` (24),
  `test/intent.test.ts` (+3), `test/jarvis-voice-contract.test.ts` (5); `npm run speech:probe`
  spoke a line with Microsoft David in 8 s; `npm run desktop:probe` listed 20 windows read-only.
  **Not seen on screen, and no plan has run against the desktop:** the first one is with William
  watching. A LOOK → System switch "JARVIS Voice window" opens it.
- [x] **M13.2 A synthesis server for voice profiles** (2026-09-24, heard). `tools/speech-server.py`
  (F5-TTS, reference-clip synthesis, 127.0.0.1:47832), `npm run speech:install` (Python 3.10 venv,
  torch 2.11.0+cu128 on the RTX 5070, f5-tts 1.1.22), `npm run speech:serve`, `npm run
  profile:import`. Evidence: William's 380 AIFF clips imported as profile `jarvis` (358 in, 22 too
  short, all transcribed by whisper, 122 usable as a reference); a test line synthesised in his
  voice (400 KB WAV, 8 s) and played through the speakers; `settings.json` now `speech.backend:
  server`, `profile: jarvis`. Found by doing: torchaudio 2.9+ decodes through torchcodec, which
  wants FFmpeg; the server reads its own WAVs with soundfile instead. Still open: **USE THIS VOICE**
  and SkynetOS's own start of the server, unseen in the app; the fine-tuned voice (shape 2).
- [x] **Later 2026-09-24: the profile is heard, and JARVIS talks back** (from `handoff.md` "JARVIS
  Voice — 2026-09-24" items 8–11, not yet on this roadmap). William's 380 AIFF clips imported and
  synthesised aloud in his own voice; `settings.json` now `speech.backend: server`, `profile:
  jarvis`. An unrecognised sentence now goes to headless `claude -p` (Haiku, no tools) for a spoken
  two-sentence reply, then the microphone reopens once without the wake phrase for a follow-up
  sentence (`converse.ts`, `voice.ts` `listenAgain`, `test/converse.test.ts` 11,
  `test/voice-service.test.ts` +6). The old 2.2 s hand-off that typed unrecognised sentences into
  the Face's own conversation is gone — only "ask the face …" reaches it now. The VOICE button now
  opens the hologram window directly, and its five buttons fit the 240 px square without clipping.
  **Not heard live**, per `handoff.md` and the 2026-09-24T23:31 mail to the Face.
- [x] **M13.3 The planner** (2026-09-27; docs/11 § Slice 2). A desktop request the rules do not
  match ("open my most recent project in After Effects", "do the notepad test but in Word") goes,
  with DESK on and `desktop.planner` not off, through the user-only `desktop:plan` to headless
  `claude -p` (converse.ts's shape: no tools, no MCP servers, 30 s, `desktop.plannerModel`), with
  the windows, monitors, catalogue, the planner's own log and up to three saved actions as worked
  examples (summary lines only, coordinates scrubbed), under 6,000 characters. `normalisePlan`
  passes six step kinds (`launch`, `focus`, `place`, the new `uiaClick` by UI Automation name,
  `keys`, `wait` ≤ 3 s) and runs nothing if it dropped anything; the line is spoken from main, then
  `runPlan` runs it; `%APPDATA%/SkynetOS/desktop/planner.log.jsonl`. `packages/shared/planner.ts`,
  `src/main/services/planner.ts`, `test/planner.test.ts` (18); `npm run typecheck` clean. No
  screenshot (the design's `--allowedTools Read` was dropped: the planner has no tools). **Not run:
  no `claude -p` plan has been asked for and no plan has run against the desktop**; the first is
  with William watching.
- [x] **M13.4 Action recording** (2026-09-26, TRAIN ACTION in the DESK panel). The helper's watch
  mode records clicks with their UI Automation target, wheel and keys while the light is on, pauses
  itself on sign-in windows, saves to `userData/desktop/recordings/`, and replays through three
  adaptation tiers (element by name, window-relative, screen). `packages/shared/actions.ts`,
  `services/action-recorder.ts`, `test/actions.test.ts` (14). **No recording or replay has been
  run**; the first is with William watching. Recordings are also the worked examples M13.3 wants.
- [x] **M13.5 A tray icon** (2026-09-27), so the minimised window has a second home. The JARVIS
  orb in the hologram's six blues, 16/32 px (`npm run icon:tray` → `assets/tray/`); left click brings
  the board back; the menu opens the board or JARVIS Voice, switches Voice, Desk control and Start
  with Windows, and quits. `tray.minimizeToTray` (default off). `src/main/services/tray.ts`,
  `packages/shared/tray.ts`, `test/tray.test.ts` (13). No new channel. Not yet seen on the taskbar.
  The 240 px question is closed by M13.6: the window is 480 px, and full height in DESK mode.
- [x] **M13.6 The globe** (2026-09-26): a hand-written WebGL2 renderer (`src/renderer/hologram/`),
  480 px, a gridded short-depth sphere with wisps, driven by `speech:levels` (eight bands →
  horizontal distortion, rms → vertical) and `voice:levels`; LISTENING brightens the whole picture;
  recent files and programs orbit as icons and sit pinned at permanent coordinates
  (`globe-atlas.ts`, `userData/globe-atlas.json`); what Claude Code touches is summoned to the
  centre and drawn as paper, a typed terminal, a wireframe or a folder (`activity-feed.ts`,
  `holo-content.ts`, `holo-scene.ts`); CLOSE closes, DESK moves it to monitor one at full height.
  Tests: `hologram-levels` 18, `hologram-controls` 6, `globe-atlas` 34, `activity-events` 11,
  `holo-content` 10. **Not seen on screen: the first `npm run boot` is the shader compile.**
- [x] **M13.7 Every control by voice** (2026-09-26): `hologram-control.ts` ids on every control,
  spoken forms for each (`test/intent.test.ts` walks the list), "stop" variants, "shut yourself
  down" (the program only), dictation on `Ctrl+Alt+D`, saved actions by name.
- [ ] **M13.8 The fine-tuned voice** (begun 2026-09-26): `npm run speech:finetune -- prepare|train|
  status|prune|apply|eval jarvis`; a 1,500-update F5-TTS fine-tune on 117 clips (7.8 min) started
  on the RTX 5070; `tools/speech-server.py` loads a profile's `finetune` checkpoint and scores
  reference clips. Tick when `apply` has run and William has heard it. Next if timbre is still
  short: an RVC (Applio) layer, the survey's route 2.
- [ ] **M13.9 The Iron Man globe, the rest of it**: a real scroll for long documents with a page
  cache on disk, code diffs from Edit tool inputs rather than a file re-read, 3D model textures,
  a session picker when several sessions run, and the planner (M13.3) driving desktop actions
  from the recorded examples.

**Exit:** SkynetOS starts with Windows, the square is bottom-right, and "Jarvis, open after effects
on one and firefox on two" does exactly that while the sphere talks him through it in his own
recorded voice.

### Built 2026-09-11: boot, replace-on-launch, start with Windows

- `npm run boot` builds and starts a refreshed SkynetOS. A copy already open hands over to it
  (newest wins; `src/main/services/instance.ts`).
- "Start SkynetOS with Windows" is a switch in the LOOK panel's SYSTEM section, or
  `npm run autostart:on|off|status`. It is per machine and per user.
- Not yet run for real: the hand-over between two live copies, and a sign-in start. See handoff.md.

---

## Deliberately out of scope for v1
Multi-machine sync · multi-user · plugin marketplace · macOS/Linux · a visual scripting layer. Each is a fine v2 idea and a great way to never ship v1.

(A "mobile companion" stood on this list until 2026-09-11, when William asked for it. It is M9 above, designed in docs/08, and scheduled after M8 rather than excluded.)

## Sequencing advice
M0–M4 is the useful core; if you only ever build that, you have a launcher you'll open daily. M5 is what makes it fun. M6 is what makes it yours. M7–M8 are what make it SkynetOS.

## M14 — The console: every agent as a tab — **slice 1 built 2026-11-28, not yet used by William**

Design and rules: docs/12-CONSOLE.md, docs/07 § The console. William's ask, 2026-11-28: a console
that replaces the board as the window that opens, with every agent in a tab that says whether it
is working, finished, stuck or waiting on him; JARVIS as its secretary; the whole of it from the
phone; SkynetOS as the one place his Claude Code agents are run from.

| | Scope | State |
|---|---|---|
| **M14.1** | Embedded sessions: `claude` in a ConPTY SkynetOS holds, state from Claude Code's hooks | **Built.** `services/agent-pty.ts`, `packages/shared/agent-state.ts`, `test/agent-state.test.ts` (29) |
| **M14.2** | The console window, opening at launch; the board hidden behind it | **Built.** `ui/ConsoleApp.tsx`, `services/console-window.ts`, `settings.console.primary` |
| **M14.3** | JARVIS's console sentences | **Built, never spoken.** `packages/shared/console-voice.ts`, `test/console-voice.test.ts` (18) |
| **M14.4** | The console on a paired device, full control | **Allowlisted and laid out, never opened on a phone** |
| **M14.5** | Elevated start with no prompt | **Script written, not run** (`npm run autostart:elevated:on`, William's click) |
| **M14.6** | The loadout: skills, plugins, MCP servers and standing knowledge attached at launch, per-agent switches | **Built.** `loadout/`, `services/console-prefs.ts`; the kit written by two agents and validated |
| **M14.7** | Agent to agent: `skynet-comms`, delivered into a session at rest, 3/hour | **Built.** `tools/skynet-comms-mcp.mjs`, `agentSend` |
| **M14.8** | A conversation view beside the terminal | **Built**, from hook payloads (`feedFromHook`), not the transcript |
| **M14.9** | Add a repo from the console; `git fetch` beside an embedded launch; an ADMIN badge | **Built** |
| **M14.10** | The main agent, drawn apart | **Built.** `prefs.main`, default the Hands node |
| **M14.11** | Model and effort per agent | **Built.** `applyChoice`, `/model` and `/effort` into a session at rest |
| **M14.12** | Files and images: drop, paste, attach, upload from a device | **Built.** `console:upload` |
| **M14.13** | The PR and CI queue, per agent and across all | **Built**, read-only, through `gh` |
| **M14.14** | Group chats | **Built.** `postToGroup`; replies posted back; no live relay, on purpose |
| **M14.15** | The home-screen app on iPhone and iPad | **Built and photographed at phone and tablet size over the bridge; not yet on a real device** |
| **M14.16** | Approve or merge from the queue; push notifications; voice for groups | Not started |

**Exit for M14:** William starts three agents from the console, leaves, and from his phone on
mobile data sees which one needs him, answers its prompt, and gives another a new task; and at the
desk asks "Jarvis, who needs me?" and hears the right answer.

**Proof so far:** `npm run smoke:console` drives real sessions on Haiku through a turn, a follow-up,
the comms tool, the skills plugin, an upload, the queue, a two-member group chat, and the console
over the bridge at iPhone and iPad size, and photographs each. Verify green, 156 files, 2,441
tests.

## M15 — Obsidian mode: the vault as the whole sphere — **defined 2026-12-05, not started**

William, 2026-12-05: "add an obsidian mode where it's just a maximized sphere of the dot matrix with
increased detail/resolution, where jarvis voice can interact with the dot matrix and I can open the
individual dots and read their notes or files. So the main jarvis globe would disappear in obsidian
mode and it would just be a more detailed version of the dot matrix. Add a mechanism for me to
manually add connectors / references /tags to notes in the interface, and lets work toward making it
so every file has tags or references so that none are solo floating on the boarder"

Builds on: the JARVIS window (M13), the vault cloud and its raster (`packages/shared/vault-graph.ts`,
`vault-raster.ts`, 2026-12-05), and the vault-linking writer with its plan, APPLY and UNDO
(`src/main/services/vault-links.ts`). Not on the phone path that keeps M14 open.

| | Scope (smallest first) | State |
|---|---|---|
| **M15.1** | Read a note: main finds the Obsidian vaults the boards point at and answers a note by its vault-relative path (text capped, a cloud-only note refused in words and never downloaded, hidden and secret paths refused); an attachment is named, opened only on his click | Not started |
| **M15.2** | The mode: the JARVIS window's globe and its layers give way to the vault's sphere at the window's full size and resolution (key O, a nav button, Esc out); drag, turn, zoom, hover, pick, arrow keys from dot to dot; Enter opens the reader | Not started |
| **M15.3** | Manual edits from the reader: + TAG (frontmatter `tags`), + LINK (a `[[link]]` to another note, picked by search), each kept as an original and undone by Ctrl+Z in the mode; the new line drawn at once | Not started |
| **M15.4** | Voice: "Jarvis, Obsidian mode", "leave Obsidian mode", "find …", "open …", "next", "read it" (spoken by the local voice), "close" | Not started |
| **M15.5** | No dot alone: the count of notes with no link and no tag on screen; a plan that proposes at least one link or tag for each (and a note that references each loose attachment), previewed, written by his APPLY, put back by UNDO; what cannot be connected is named, with why | Not started |

**Exit for M15:** in the JARVIS window William says "Jarvis, Obsidian mode" and the globe gives way to
his vault's sphere, filling the window, one dot per note. He says "find" and a topic: the matching
dots light and JARVIS says how many. He opens one and reads it in the window. From the reader he adds
a tag and a link to another note, sees the new line between the two dots, and takes it back with
Ctrl+Z. The count of notes alone is on screen, and after he applies the proposed references it reads
0, or names each note that could not be connected and why.


## M16 — The link: the PC and the laptop as one SkynetOS — **slice 1 built 2026-12-05, never run between the two machines**

docs/15-LINK.md is the design. The laptop pairs with the PC as its satellite over the docs/08 bridge:
it shows the PC's console in a window, takes `task` and `tests` jobs from the PC, and reports its
load every 5 s. The PC's scheduler asks a gate about each due slot (one clock, so nothing fires
twice), a `task.scheduled` node may say `machine: primary | satellite | auto`, `npm test` can be cut
between the two by free processors, and the laptop's WSL runner is held awake while SkynetOS is open.
On JARVIS' globe the laptop is the largest moon on the PC, and the centred moon on the laptop, with a
ribbon between the two.

- [x] Roles, frames, placement, the gate, the cut: `packages/shared/link.ts`, `test/link.test.ts`
- [x] The wire, on the docs/08 socket: `link-host.ts`, `link-client.ts`, `test/link-wire.test.ts`
- [x] The scheduler's gate, `markSlot`, RUN NOW by pin: `test/schedule.test.ts`
- [x] The laptop's windows and the LINK panel (LOOK → SYSTEM, and `#link`)
- [x] The runner's state and the WSL hold: `link-runner.ts`, `docs/guides/two-machine-ci.md`
- [x] The other machine on the globe: `packages/shared/link-globe.ts`
- [ ] **Paired and run between the two real machines** (William: docs/15 § Setting it up)
- [ ] Seen: the PC window on the laptop, the moon on the PC's globe, the centred moon on the laptop's
- [ ] A split test run timed against one machine
- [ ] Later slices (docs/15 § Later): laptop-run agents in the PC's console; hold a quit while the runner is busy; verify, not only test, across both
