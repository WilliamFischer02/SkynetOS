---
updated: 2026-09-11
purpose: The ONLY codex file loaded into JARVIS's standing context. A map, not content. Keep under 150 lines.
---

# Codex index

Read the file, don't guess from the line. Each line: path — one-sentence identity — STATUS — current blocker.

## Meta
- `persona.md` — who JARVIS is and how it behaves.
- `personas/jarvis-voice.md` — how JARVIS sounds and what he knows. Read with persona.md.
- `personas/voice-blend.md` — a 50/50 blend of the voice William asked for and the one JARVIS would
  choose, dial by dial. PROPOSED 2026-09-11; not in force until William adopts it.
- `personas/obsidian.md` — the Obsidian knowledge profile: vaults, properties, tags, links,
  Dataview/Templater, Canvas/Bases, plugin development, William's vaults. Inlined into every
  Obsidian-aware session's briefing (OBSIDIUS, and any node tagged `obsidian` or inside a vault).
- `JARVIS-SETUP.md` — how JARVIS is launched, which surface is which, and what the two bodies can
  and cannot each do. Read once; it is setup, not standing context.
- `board-map.md` — auto-generated room/node inventory. Regenerate with `board_read`. NOT WRITTEN YET.
- `face-brief.md` — the Face's standing orders. Face-owned, written by SkynetOS from `standing:`
  mail, never hand-edited. See `mailbox/README.md`. NOT WRITTEN YET.
- `../FACE-BOOT.md` — generated at the repo root for the Face: this index, its mail, board faults,
  Hands state. Never hand-edited.
- `../prime/README.md` — JARVIS Prime's own workspace: toolbox, playbooks, learning notes, tools
  (`board:overlap`, `board:snapshot`), a log. Method, not project facts. WRITTEN 2026-09-23.
- `briefs/` — the briefs scheduled runs hand to a fresh session: `morning-maintenance.md`,
  `email-triage.md` and `finance-review.md` (both 2026-09-23).

> **Most of the project files below still do not exist.** As of 2026-09-11, `codex/projects/`
> has fourteen real files (`time-served.md` added 2026-09-19): `dirty-plush.md`, `truthquest-retro.md`, `the-stalker.md`, `pacekeeper.md`,
> `bitrunners.md`, `mccamop.md`, `stackassembler.md`, `just1nudge.md`, `story-universe-map.md`,
> `wfp-site-ops.md`, `there-could-be-giants.md` (Phases 1–7b built, Phase 8 live-modlist gate next),
> `locibook.md` (README-only repo, no CLAUDE.md/handoff.md found — build state unverified), plus
> `skynetos.md` — added 2026-09-12: this line has pointed at it since before that date, but the
> file itself never existed until an away-mode pass wrote it. Every other line in this index is
> still a promise about a file that isn't there — JARVIS will cite it as though it read something.
> Write the next one or two you are actually working on, and delete the rest of these lines until
> they are real. Template and instructions: `JARVIS-SETUP.md` § Step 1.

## Projects — MinecraftOS
- `projects/the-stalker.md` — Fabric 26.2 adaptive hunter mod, Challenge #1. ACTIVE.
- `projects/pacekeeper.md` — Speedrun coach: live strat guidance + splits, modern versions only. ACTIVE.
- `projects/there-could-be-giants.md` — Kaiju-scale giants, ships to the Goobtropolis server. ACTIVE, Phase 8 (live-modlist gate) next.
- `projects/time-served.md` — Server-side stats HUD (days/time/deaths), modid timeserved. ACTIVE, v1.1.0 (2026-09-13). WRITTEN 2026-09-19; no CLAUDE.md/handoff.md in the repo.
- `projects/goobtropolis.md` — Bloom.host Fabric 26.2 SMP for 2-4 friends. ACTIVE. WRITTEN
  2026-10-03: this line pointed at it since before 2026-09-12, but the file never existed until now.
  No local repo for the server itself, only an exported config folder (`C:/dev/goobtropolis-configs`).
- `projects/locibook.md` — Placeable writable mind-palace books, Fabric 26.2. ACTIVE, build state unverified (no CLAUDE.md/handoff.md).
- `projects/just1nudge.md` — Off-grid block/item nudging via display entities. ACTIVE, v0.2.0.
- `projects/mccamop.md` — Client-side cinematic camera hotkey mod. ACTIVE, v1 shipped.
- `projects/dollygrip.md` — MCCamOp's sibling: offline production-camera mod, frame-locked export.
  ACTIVE, build milestone unverified. WRITTEN 2026-10-20: real repo found with zero prior codex/board
  presence; phantom proposed on minecraftos's one open slot.

## Projects — GoobOS (non-Minecraft Goob Entertainment Co. projects)
- `projects/bitrunners.md` — ASCII multiplayer web MMO, live prod deploys. ACTIVE, PR unmerged since 2026-07-12.
- `projects/bitrunners-hub.md` — BitRunners' internal ops dashboard (Cloudflare Workers, Writing/
  Code/Marketing status + shared to-do board). ACTIVE, scaffold stage. WRITTEN 2026-10-29: a real
  repo found with zero prior codex/board presence; no root phantom slot open.
- `projects/stackassembler.md` — Single-player MTG desktop simulator, three-agent studio. RETIRED 2026-10-26 on William's word; repo gone from disk, GitHub repo still up. Do not route sessions to it.
- `projects/wfp-site-ops.md` — Webflow site ops for goobscott-productions.com. ACTIVE.
- `projects/story-universe-map.md` — Obsidian plugin: fictional-universe relationship map. ACTIVE.
- `projects/magictrainer.md` — MTG deck visualizer/trainer, Tauri 2 + React. v1.0.0 BUILT AND
  TAGGED 2026-09-25, ready to ship to William. WRITTEN 2026-10-01: a real repo found with zero
  prior codex/board presence.
- `projects/ae-phantom-suite.md` — After Effects CEP plugin suite, multi-agent studio (Director +
  per-plugin engineers + researcher), two daily Claude routines already running. ACTIVE. WRITTEN
  2026-10-17: a real, large repo found with zero prior codex/board presence. Now has its own room,
  `phantomos`, found built 2026-10-20 with zero open phantoms.
- `projects/formatphantom.md` — Privacy-first browser file-conversion SaaS, 45 tools, its own
  scheduled agent fleet. ACTIVE, mid-reboot after a 49-day frozen `main`. WRITTEN 2026-10-20: a real,
  large, long-running repo found with zero prior codex/board presence; no root phantom slot open.
- `projects/abovethem.md` — Among Us companion app: overlay, Crewmate/Impostor reasoning, chat
  translation, screen capture + OCR only. ACTIVE, Phases 0–3 core live, session 3 (2026-10-21).
  WRITTEN 2026-10-21: a real repo found with zero prior codex/board presence; no root phantom slot
  open.
- `projects/jamcrammer.md` — Windows app automating Animal Jam Classic (Best Guess Hunter, Arcade
  Farmer, Opportunist, Learn), screen+OCR only. ACTIVE, M0-M11 built, live acceptance runs finding
  real bugs (a logout bug, stats-at-0) plus a new adventure-mapping sub-project. WRITTEN
  2026-11-05: a real, large repo found with zero prior codex/board presence; root phantom slot
  contested (see roadmap note).
- `projects/galactic-immersion-mod.md` — Battlefront II (2017) Frosty mod: in-helmet POV HUDs,
  first-person overhaul, redesigned indicators. ACTIVE, M0 partial/M1 discovery spikes mostly
  done, nothing built in Frosty itself yet. WRITTEN 2026-11-05: a real repo found with zero prior
  codex/board presence; root phantom slot contested (see roadmap note).
- `projects/deadbymapper.md` — Dead by Daylight live minimap companion, observe-only fair-play
  design, nine-lane multi-agent studio. ACTIVE, verified on hardware through M1 perception; audio
  cues still withheld pending accuracy; exe one rebuild behind its own code. WRITTEN 2026-11-12: a
  real repo found with zero prior codex/board presence; root phantom slot contested (see roadmap
  note).
- `projects/galactic-immersion-mod.md` — Frosty UI-category mod for Battlefront II (2017):
  in-helmet HUDs, first-person camera, redesigned indicators. ACTIVE, research/planning complete,
  M0/M1 implementation not yet started. WRITTEN 2026-11-28: a real repo found with zero prior
  codex/board presence; no root phantom slot open.
- `projects/xrealmultiview.md` — XREAL 1S glasses as a multi-monitor workspace, Windows C++.
  ACTIVE, v0.1.0 (2026-11-17): Canvas mode works, World mode built but untested by a person.
  WRITTEN 2026-11-28: a real repo found with zero prior codex/board presence; no root phantom slot
  open.
- `projects/goobentertainmentsite.md` — goobentertainment.com company site, Astro + Cloudflare
  Workers. ACTIVE, v0.1.0, state otherwise unverified. WRITTEN 2026-11-28: a real repo found with
  zero prior codex/board presence; no root phantom slot open. Contains a stray nested
  AE-Phantom_Suite checkout under `_incoming/ae/`, flagged for William, not investigated.

## Projects — GameOS
- `projects/truthquest-retro.md` — 3D terraced-hill platformer, custom C++ engine, Steam target. ACTIVE.
- `projects/forge-editor.md` — William-only level/asset editor. Biggest focus of TQR.
- `projects/handheld.md` — 5 self-built units, ESP32-S3 route. PAUSED — platform fork undecided.

## Projects — StoryOS
- `projects/something-in-the-woods.md` — First-person present-tense horror-thriller, Leavenworth WA.
- `projects/dirty-plush.md` — 8-chapter literary mystery + 8-episode limited series, Ray Vega, 1994.
  ACTIVE. WRITTEN 2026-09-11: the repo, the HUD, the vault layout, and the `research/` library with
  the rules for adding to it.

## Projects — DeductionOS
- `projects/deduction-training.md` — 16-week evidence-based observation curriculum + Anki deck v2.

## Projects — LifeOS (the Face's drop of 2026-09-25; figures live under private/)
- `projects/rent-run.md` — Income recovery: 216-option research, the Rent Run artifact, the ledger. ACTIVE.
- `projects/financeos.md` — FinanceOS room (built 2026-09-23): live balances (SimpleFIN), INCOME LAUNCHER, CC-FINANCE. ACTIVE — launcher and feed pending (Phases 3–4).
- `projects/scheduleos.md` — ScheduleOS room: Reclaim MCP, week preview, CC-SECRETARY. ACTIVE — room built, timezone fixed, Reclaim authenticated, real PBS shifts and prep chains live on the calendar (2026-09-30); habits.json rewrite from his real set still open.

## Projects — Personal tooling
- `projects/comiccaster.md` — Private comic/manga server (Komga + Tailscale Serve + Yomu) for
  William's laptop and iPads. ACTIVE, Phases 0–5 done (per README, 2026-11-17), Phases 6–8
  (iPad pairing, acceptance tests, handoff docs) open. WRITTEN 2026-11-28: a real repo found with
  zero prior codex/board presence; no open personal-tooling room slot.
- `projects/wochit.md` — Watch-together app for William + girlfriend (iPhone), host/shared/client
  pnpm monorepo. ACTIVE per standing memory, state unverified this pass. WRITTEN 2026-10-20: real
  repo found with zero prior codex/board presence; no root phantom slot open.
- `projects/jamcrammer.md` — Screen-only Animal Jam Classic automation (pixels in, OS input out,
  no memory/packet access). ACTIVE, M0-M11 built, laptop bring-up done 2026-10-29. WRITTEN
  2026-10-29: a real repo found with zero prior codex/board presence; `ph_jamcrammer` proposed on
  root (filled the slot StackAssembler's retirement freed, root back to 4/4).

## Projects — Streaming
- `projects/streaming.md` — Streamer.bot, OBS, the stream-tools relay; Discord, Twitch bio, VOD pipeline queued. WRITTEN 2026-09-30.
- `projects/streamfx.md` — port of Xaymar's StreamFX to OBS 33: upstream cloned to `C:/dev/StreamFX`, scoped, no build attempted. WRITTEN 2026-11-03.
- `projects/streamtools.md` — StreamTools, the one-exe creator hub at `C:/dev/StreamTools` (modes, footage, VOD → YouTube, clipper, React → Resolve, calibration). ACTIVE, first build and first live Stream-mode switch 2026-12-01; nothing committed. WRITTEN 2026-12-01.

## Projects — BroadcastOS (William's Montana PBS graphics-op tooling)
- `projects/statpopperlive.md` — Stat Pop Board: live stat-pop suggestions read from StatBroadcast's
  page for MSU volleyball broadcasts. ACTIVE, v0.3.0 shipped 2026-10-17. WRITTEN 2026-10-17: a real,
  deployed repo found with zero prior codex/board presence.

## Projects — SkynetOS itself
- `projects/skynetos.md` — This program. See the repo's docs/ for the spec; this file tracks state only.
- `../docs/12-ASSISTANT.md` — PROPOSED 2026-11-11, Part A measured the same evening (OmniVoice 1,182 ms first audio, gate missed by 182 ms; IndexTTS awaiting its licence): VoiceStudio verdict (spike behind a latency gate) and the phased plan for JARVIS as a tool-using desktop agent (headless claude -p + one MCP server of ours). Not normative until William adopts it.

## Decisions
- `decisions/` — one file per decision, append-only, newest filename wins on conflict.

## Journal & handoffs
- `journal/YYYY-MM.md` — nightly five-line summaries.
- `journal/wordcount.md` — the weekly StoryOS manuscript word ledger, one section appended per
  Sunday by T1 WEEKLY WORDCOUNT; counted by `npm run wordcount` (`prime/tools/wordcount.ts`) since 2026-11-01.
- `handoffs/<project>.md` — current state per agent, overwritten each session.
- `handoffs/financeos-scheduleos.md` — the build handoff for the 2026-09-25 drop; superseded by
  `handoffs/financeos.md` and `handoffs/scheduleos.md` after Phase 7.
